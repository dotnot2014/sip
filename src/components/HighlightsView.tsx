/**
 * [INPUT]: openEpisodeFromCommand 统一跳转并保留返回点。study 校准节目时间。SIP_ACCENT 提供品牌橙。Popup/popupAnchor 提供统一导出浮层菜单。MarkdownNoteView 渲染多行 Markdown 批注。depends on nsh primitives (Clipboard, List, openUrl), Input from "nsh/base", sipApi, appStore, fonts, Icons
 * [OUTPUT]: 支持从 Cmd+K 精准定位任意历史金句并置顶高亮（`pendingHighlightFocus`）。金句页提供单行整合工具栏、导出菜单、分批展开、多行 Markdown 笔记录入/渲染及返回节目/原书/原文/海报操作。exports HighlightsView unified knowledge notebook for RSS article highlights and SubCast media quotes with one-click Poster Studio launch
 * [POS]: Dedicated Knowledge Studio view rendered inside KnowledgeHub (or standalone when sole tab) when activeChannel.mode === "highlights"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SIP_ACCENT, SIP_LAYOUT } from "../utils/tokens";
import { t } from "../utils/i18n";
import { Clipboard, computed, effect, List, openUrl, signal, Text, View } from "nsh";
import { Input, TextView } from "nsh/base";
import { sipApi } from "../api/client";
import {
  activeChannel,
  openEpisodeFromCommand,
  escapeDismissTick,
  openArticleNotesFromKnowledge,
  deleteHighlightById,
  highlights,
  highlightsLoading,
  loadHighlights,
  notify,
  openPosterForQuote,
  openSettingsPage,
  pendingHighlightFocus,
  saveHighlight,
  sidebarVisible,
  sipSettings,
} from "../store/appStore";
import type { HighlightItem } from "../types";
import { playbackTime } from "../store/study";
import { resolveFontFamily } from "../utils/fonts";
import { openBookFromDeepLink } from "../store/bookStore";
import { parseHighlightColor, stripHighlightColorTag } from "../utils/textHighlights";
import { isDocNoteHighlight } from "../utils/tagSuggestions";
import { formatRelativeTime } from "../utils/format";
import { MarkdownNoteView } from "./MarkdownNoteView";
import {
  BookMarked,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderSync,
  Highlighter,
  Ico,
  ImageIcon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Trash2,
  X,
} from "./Icons";
import { Popup, popupAnchor } from "./Popup";
import { SipButton } from "./SipButton";
import { SipEmptyState } from "./SipEmptyState";
import { SipTooltip } from "./SipTooltip";

const PAGE_SIZE = 40;

export function HighlightsView(props: { embedded?: boolean } = {}) {
  let request = 0;
  async function openSource(h: HighlightItem) {
    const ticket = ++request, origin = activeChannel();
    const stillHere = () => ticket === request && activeChannel() === origin;
    if (openBookFromDeepLink(h.sourceUrl)) return;
    if (h.sourceKind === "media" && h.sourceId) {
      try {
        const d = await sipApi.getEpisodeDetail(h.sourceId);
        if (!stillHere()) return;
        let progress = h.timestampSec ?? d.episode.progress;
        try {
          const raw = JSON.parse(h.anchorJson || "{}").start;
          if (Number.isFinite(raw)) progress = playbackTime(raw, d.study);
        } catch { /* 旧版摘录只保存播放时间。 */ }
        const episode = { ...d.episode, progress };
        await openEpisodeFromCommand(episode.id, { detail: { ...d, episode } });
        return;
      } catch {
        if (!stillHere()) return;
        if (!h.sourceUrl) { notify("找不到这期节目", "error"); return; }
      }
    }
    if ((h.sourceKind === "article" || h.sourceKind === "obsidian") && h.sourceId) {
      await openArticleNotesFromKnowledge(h.sourceId, h.sourceKind);
      return;
    }
    if (h.sourceUrl) void openUrl(h.sourceUrl);
  }

  const filterKind = signal<"all" | "article" | "media" | "book" | "obsidian" | "weread">("all");
  const entryFilter = signal<"all" | "doc_note" | "highlight">("all");
  const activeTagFilter = signal<string | null>(null);
  const query = signal("");
  const focusedHighlightId = signal<string | null>(null);
  const displayLimit = signal(PAGE_SIZE);

  effect(() => {
    const target = pendingHighlightFocus();
    if (!target) return;
    pendingHighlightFocus.set(null);
    filterKind.set("all");
    entryFilter.set("all");
    activeTagFilter.set(null);
    query.set("");
    displayLimit.set(PAGE_SIZE);
    focusedHighlightId.set(target.id);
  });
  const composeOpen = signal(false);
  let lastHlEsc = escapeDismissTick();
  effect(() => {
    const tick = escapeDismissTick();
    if (tick !== lastHlEsc) {
      lastHlEsc = tick;
      composeOpen.set(false);
    }
  });
  const exportMenuOpen = signal(false);
  const exportAnchor = popupAnchor();
  const newQuote = signal("");
  const newZh = signal("");
  const newSource = signal("");
  const newNote = signal("");
  const savingManual = signal(false);

  const activeFontFamily = computed(() => resolveFontFamily(sipSettings().fontFamily));

  const availableTags = computed(() => {
    const counts = new Map<string, { label: string; count: number }>();
    for (const h of highlights()) {
      for (const raw of h.tags ?? []) {
        const clean = raw.trim().replace(/^#/, "");
        if (!clean || clean === "金句") continue;
        const key = clean.toLowerCase();
        const prev = counts.get(key);
        if (prev) prev.count += 1;
        else counts.set(key, { label: clean, count: 1 });
      }
    }
    return Array.from(counts.values())
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .slice(0, 14)
      .map((x) => x.label);
  });

  const queryMatchedHighlights = computed(() => {
    const q = query().trim().toLowerCase();
    const ef = entryFilter();
    const tagF = activeTagFilter()?.toLowerCase() ?? null;
    return highlights().filter((h) => {
      if (ef === "doc_note" && !isDocNoteHighlight(h)) return false;
      if (ef === "highlight" && isDocNoteHighlight(h)) return false;
      if (tagF && !(h.tags ?? []).some((t) => t.trim().replace(/^#/, "").toLowerCase() === tagF)) {
        return false;
      }
      if (!q) return true;
      const hay = `${h.quoteOrig} ${h.quoteZh} ${h.note} ${h.sourceTitle} ${h.sourceAuthor} ${(h.tags ?? []).join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  });

  const visibleHighlights = computed(() => {
    const k = filterKind();
    const base = queryMatchedHighlights();
    const filtered = k === "all" ? base : base.filter((h) => h.sourceKind === k);
    const focusId = focusedHighlightId();
    if (!focusId || query().trim() !== "") return filtered;
    const target = filtered.find((h) => h.id === focusId);
    if (!target) return filtered;
    return [target, ...filtered.filter((h) => h.id !== focusId)];
  });

  const pagedHighlights = computed(() => visibleHighlights().slice(0, displayLimit()));
  const remainingCount = computed(() => Math.max(0, visibleHighlights().length - pagedHighlights().length));

  async function handleAddManual() {
    if (savingManual() || (!newQuote().trim() && !newZh().trim())) return;
    savingManual.set(true);
    try {
      const created = await saveHighlight({
        sourceKind: "article",
        sourceId: "",
        sourceTitle: newSource().trim() || "随手摘录",
        sourceAuthor: "Sip · 细品",
        sourceUrl: "",
        quoteOrig: newQuote().trim(),
        quoteZh: newZh().trim(),
        note: newNote().trim(),
      });
      if (created) {
        newQuote.set("");
        newZh.set("");
        newSource.set("");
        newNote.set("");
        composeOpen.set(false);
      }
    } finally {
      savingManual.set(false);
    }
  }

  async function handleExportMarkdown() {
    exportMenuOpen.set(false);
    try {
      const { markdown } = await sipApi.exportHighlightsMarkdown();
      await Clipboard.write({ text: markdown });
      notify("已复制全部笔记为 Markdown");
    } catch (e) {
      notify(`导出失败：${String(e)}`, "error");
    }
  }

  return (
    <View testID="highlights-view" class="flex-1 bg-background flex-col overflow-hidden">
      {/* Standalone Header (only when not inside KnowledgeHub) */}
      <If when={!props.embedded}>
        <View
          desktop={{ windowDrag: true }}
          class="flex-row items-center justify-between pr-5 border-b border-border bg-background"
          style={{
            height: SIP_LAYOUT.TOP_BAR_H,
            paddingLeft: sidebarVisible() ? 20 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
          }}
        >
          <View class="flex-row items-center gap-2.5">
            <View
              onPress={() => sidebarVisible.update((v) => !v)}
              role="button"
              accessibilityLabel={sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar")}
              tooltip={<SipTooltip label={() => (sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar"))} />}
              style={{ cursor: "pointer" }}
              class="p-1.5 rounded-md hover:bg-accent active:opacity-75"
            >
              <Ico
                icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
                size={15}
                class="text-muted-foreground"
              />
            </View>
            <Ico icon={Highlighter} size={15} class={SIP_ACCENT.icon} />
            <Text class="text-[14px] font-semibold text-foreground">{t("highlights.title")}</Text>
          </View>
        </View>
      </If>

      {/* Single Unified Contextual Toolbar + Entry Type & Tag Filters */}
      <View class="border-b border-border/60 bg-background px-8 py-2.5 items-center gap-2">
        <View class="w-full flex-row flex-wrap items-center justify-between gap-2.5" style={{ maxWidth: 880 }}>
          {/* Source Filter Pills */}
          <View class="flex-row items-center gap-1 flex-wrap">
            <Each
              of={[
                { id: "all" as const, label: () => t("highlights.filterAll") },
                { id: "article" as const, label: () => t("highlights.filterArticle") },
                { id: "obsidian" as const, label: () => t("highlights.filterLocal") },
                { id: "weread" as const, label: () => t("highlights.filterWeRead") },
                { id: "media" as const, label: () => t("highlights.filterMedia") },
                { id: "book" as const, label: () => t("highlights.filterBook") },
              ]}
            >
              {(f) => {
                const active = () => filterKind() === f().id;
                return (
                  <View
                    onPress={() => {
                      filterKind.set(f().id);
                      focusedHighlightId.set(null);
                      displayLimit.set(PAGE_SIZE);
                    }}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      active()
                        ? "rounded-lg bg-foreground/10 px-2.5 py-1 flex-row items-center gap-1"
                        : "rounded-lg px-2.5 py-1 hover:bg-muted/60 active:opacity-75 flex-row items-center gap-1"
                    }
                  >
                    <Text
                      class={
                        active()
                          ? "text-[12px] font-medium text-foreground"
                          : "text-[12px] text-muted-foreground"
                      }
                    >
                      {f().label()}
                    </Text>
                    <If when={f().id === "all"}>
                      <Text class="text-[11px] tabular-nums text-muted-foreground/80">
                        {queryMatchedHighlights().length}
                      </Text>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>

          {/* Search + Add + Overflow Export Menu */}
          <View class="flex-row items-center gap-2">
            <View
              class="flex-row items-center gap-1.5 rounded-lg border border-border/60 bg-muted/45 px-2.5 py-1"
              style={{ width: 204 }}
            >
              <Ico icon={Search} size={12.5} class="text-muted-foreground" />
              <Input
                value={query()}
                placeholder={t("highlights.searchPlaceholder")}
                onChange={(e) => {
                  query.set(e.value);
                  focusedHighlightId.set(null);
                  displayLimit.set(PAGE_SIZE);
                }}
                class="flex-1 text-[12px] text-foreground"
              />
              <If when={query().length > 0}>
                <View
                  onPress={() => {
                    query.set("");
                    focusedHighlightId.set(null);
                    displayLimit.set(PAGE_SIZE);
                  }}
                  role="button"
                  accessibilityLabel="清除搜索"
                  style={{ cursor: "pointer" }}
                  class="rounded p-0.5 hover:bg-accent active:opacity-75"
                >
                  <Ico icon={X} size={11.5} class="text-muted-foreground" />
                </View>
              </If>
            </View>

            <View
              testID="highlights-add-btn"
              onPress={() => composeOpen.update((v) => !v)}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-1 rounded-lg bg-primary px-2.5 py-1.5 hover:opacity-90 active:opacity-80"
            >
              <Ico icon={composeOpen() ? X : Plus} size={12.5} class="text-primary-foreground" />
              <Text class="text-[12px] font-medium text-primary-foreground">
                {composeOpen() ? t("highlights.collapse") : t("highlights.addHighlight")}
              </Text>
            </View>

            <View
              ref={exportAnchor.ref}
              testID="highlights-export-btn"
              onPress={() => exportMenuOpen.update((v) => !v)}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-1 rounded-lg border border-border/75 bg-card px-2.5 py-1.5 hover:bg-muted/60 active:opacity-75"
            >
              <Ico icon={Download} size={12.5} class="text-muted-foreground" />
              <Text class="text-[12px] text-foreground">{t("highlights.export")}</Text>
              <Ico icon={ChevronDown} size={11.5} class="text-muted-foreground" />
            </View>
          </View>
        </View>

        {/* Secondary Row: Entry Type Switch (全部 / 整篇笔记 / 划线笔记) + Clickable User Tags */}
        <View class="w-full flex-row flex-wrap items-center justify-between gap-2" style={{ maxWidth: 880 }}>
          <View class="flex-row items-center gap-1 rounded-lg bg-muted/70 p-0.5">
            <Each
              of={[
                { id: "all" as const, label: "全部" },
                { id: "doc_note" as const, label: "整篇笔记" },
                { id: "highlight" as const, label: "划线笔记" },
              ]}
            >
              {(et) => {
                const active = () => entryFilter() === et().id;
                return (
                  <View
                    testID={`highlights-entry-${et().id}`}
                    onPress={() => {
                      entryFilter.set(et().id);
                      focusedHighlightId.set(null);
                      displayLimit.set(PAGE_SIZE);
                    }}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      active()
                        ? "rounded-md bg-card px-2.5 py-0.5 shadow-xs"
                        : "rounded-md px-2.5 py-0.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        active()
                          ? "text-[11.5px] font-medium text-foreground"
                          : "text-[11.5px] text-muted-foreground"
                      }
                    >
                      {et().label}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>

          <If when={availableTags().length > 0}>
            <View class="flex-row flex-wrap items-center gap-1">
              <Each of={availableTags()}>
                {(tg) => {
                  const active = () =>
                    activeTagFilter()?.toLowerCase() === tg().toLowerCase();
                  return (
                    <View
                      onPress={() => {
                        activeTagFilter.set(active() ? null : tg());
                        focusedHighlightId.set(null);
                        displayLimit.set(PAGE_SIZE);
                      }}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        active()
                          ? "rounded-md bg-sip-dot/15 px-2 py-0.5"
                          : "rounded-md bg-muted/60 px-2 py-0.5 hover:bg-muted active:opacity-75"
                      }
                    >
                      <Text
                        class={
                          active()
                            ? `text-[11px] font-medium ${SIP_ACCENT.text}`
                            : "text-[11px] text-muted-foreground"
                        }
                      >
                        #{tg()}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>
        </View>
      </View>

      <If when={exportMenuOpen()}>
        <Popup anchor={exportAnchor} align="end" close={() => exportMenuOpen.set(false)}>
          <View
            class="rounded-xl border border-border bg-popover p-1.5 shadow-lg gap-0.5"
            style={{ width: 176 }}
          >
            <View
              onPress={() => void handleExportMarkdown()}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-muted/70 active:opacity-75"
            >
              <Ico icon={Copy} size={13} class="text-muted-foreground" />
              <Text class="text-[12.5px] text-foreground">{t("highlights.exportMarkdown")}</Text>
            </View>
            <View
              onPress={() => {
                exportMenuOpen.set(false);
                openSettingsPage("feeds");
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-muted/70 active:opacity-75"
            >
              <Ico icon={FolderSync} size={13} class={SIP_ACCENT.icon} />
              <Text class="text-[12.5px] text-foreground">{t("highlights.exportToFolder")}</Text>
            </View>
            <View
              onPress={() => {
                exportMenuOpen.set(false);
                openSettingsPage("weread");
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-muted/70 active:opacity-75"
            >
              <Ico icon={BookMarked} size={13} class="text-muted-foreground" />
              <Text class="text-[12.5px] text-foreground">{t("highlights.wereadSync")}</Text>
            </View>
          </View>
        </Popup>
      </If>

      {/* Collapsible Manual Quote Composer */}
      <If when={composeOpen()}>
        <View class="border-b border-border/60 bg-muted/35 px-8 py-4 items-center">
          <View class="w-full gap-2.5" style={{ maxWidth: 880 }}>
            <View class="flex-row gap-2.5">
              <View class="flex-1 rounded-lg border border-border/75 bg-card px-3 py-2">
                <Input
                  value={newQuote()}
                  multiline
                  placeholder={t("highlights.quotePlaceholder")}
                  onChange={(e) => newQuote.set(e.value)}
                  style={{ height: 54 }}
                  class="text-[13px] text-foreground"
                />
              </View>
              <View class="flex-1 rounded-lg border border-border/75 bg-card px-3 py-2">
                <Input
                  value={newZh()}
                  multiline
                  placeholder={t("highlights.translationPlaceholder")}
                  onChange={(e) => newZh.set(e.value)}
                  style={{ height: 54 }}
                  class="text-[13px] text-foreground"
                />
              </View>
            </View>
            <View class="rounded-lg border border-border/75 bg-card px-3 py-2">
              <Input
                value={newNote()}
                multiline
                placeholder={t("highlights.notePlaceholder")}
                onChange={(e) => newNote.set(e.value)}
                style={{ height: 60, lineHeight: 19 }}
                class="w-full text-[12.5px] text-foreground"
              />
            </View>
            <View class="flex-row items-center gap-2.5">
              <View class="flex-1 rounded-lg border border-border/75 bg-card px-3 py-1.5">
                <Input
                  value={newSource()}
                  placeholder={t("highlights.sourcePlaceholder")}
                  onChange={(e) => newSource.set(e.value)}
                  class="text-[12px] text-foreground"
                />
              </View>
              <View
                onPress={() => composeOpen.set(false)}
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-lg border border-border/75 bg-card px-3 py-1.5 hover:bg-muted/60 active:opacity-75"
              >
                <Text class="text-[12px] text-muted-foreground">{t("highlights.cancel")}</Text>
              </View>
              <View
                onPress={() => void handleAddManual()}
                role="button"
                style={{
                  cursor: savingManual() || (!newQuote().trim() && !newZh().trim()) ? "default" : "pointer",
                  opacity: savingManual() || (!newQuote().trim() && !newZh().trim()) ? 0.55 : 1,
                }}
                class="rounded-lg bg-primary px-4 py-1.5 hover:opacity-90 active:opacity-80"
              >
                <Text class="text-[12px] font-medium text-primary-foreground">
                  {savingManual() ? t("highlights.saving") : t("highlights.saveHighlight")}
                </Text>
              </View>
            </View>
          </View>
        </View>
      </If>

      {/* Highlights Gallery (Virtualized) */}
      <List
        class="flex-1"
        smoothWheel
        contentClass="px-8 py-6 gap-3"
        each={pagedHighlights()}
        keyExtractor={(h) => h.id}
        estimatedItemSize={164}
        empty={
          <View class="w-full items-center">
            <View class="w-full" style={{ maxWidth: 880 }}>
              <If
                when={query().trim().length > 0 || filterKind() !== "all" || entryFilter() !== "all" || Boolean(activeTagFilter())}
                else={
                  <SipEmptyState
                    kind="quotes"
                    title={highlightsLoading() ? "正在加载…" : t("highlights.emptyTitle")}
                    hint={t("highlights.emptyHint")}
                  >
                    <SipButton
                      label={t("highlights.refresh")}
                      size="sm"
                      variant="secondary"
                      onPress={() => void loadHighlights()}
                    />
                  </SipEmptyState>
                }
              >
                <SipEmptyState
                  kind="quotes"
                  title="没有匹配笔记"
                  hint="换个关键词或清除筛选"
                >
                  <SipButton
                    label="清除筛选"
                    size="sm"
                    variant="secondary"
                    onPress={() => {
                      query.set("");
                      filterKind.set("all");
                      entryFilter.set("all");
                      activeTagFilter.set(null);
                      focusedHighlightId.set(null);
                      displayLimit.set(PAGE_SIZE);
                    }}
                  />
                </SipEmptyState>
              </If>
            </View>
          </View>
        }
        footer={
          <If when={remainingCount() > 0}>
            <View class="w-full items-center pt-2 pb-4">
              <View class="w-full items-center" style={{ maxWidth: 880 }}>
                <View
                  testID="highlights-load-more-btn"
                  onPress={() => displayLimit.update((n) => n + PAGE_SIZE)}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="rounded-lg border border-border/75 bg-card px-4 py-1.5 hover:bg-muted/60 active:opacity-75"
                >
                  <Text class="text-[12px] text-muted-foreground">
                    {t("highlights.showMore", { n: remainingCount() })}
                  </Text>
                </View>
              </View>
            </View>
          </If>
        }
      >
        {(h) => {
          const isFocused = () => focusedHighlightId() === h().id;
          const isDocNote = () => isDocNoteHighlight(h());
          const pal = () => parseHighlightColor(h().color, h().note || "");
          const cleanNote = () => stripHighlightColorTag(h().note || "");
          const userTags = () =>
            (h().tags ?? [])
              .map((tg) => tg.trim().replace(/^#/, ""))
              .filter((tg) => Boolean(tg) && tg !== "金句");
          const kindLabel = () => {
            if (isDocNote()) return "整篇笔记";
            switch (h().sourceKind) {
              case "media":
                return t("highlights.kindMedia");
              case "book":
                return t("highlights.kindBook");
              case "weread":
                return t("highlights.kindWeRead");
              case "obsidian":
                      return t("highlights.kindLocal");
                    case "web_clip":
                      return t("highlights.kindWebClip");
                    default:
                      return t("highlights.kindArticle");
                  }
                };
                return (
                  <View class="w-full items-center">
                    <View class="w-full" style={{ maxWidth: 880 }}>
                  <View
                    testID={`highlight-card-${h().id}`}
                    class={
                      isFocused()
                        ? "rounded-xl border border-sip-dot/25 bg-sip-dot/5 px-5 py-4 gap-2.5"
                        : "rounded-xl border border-border/75 bg-card px-5 py-4 gap-2.5"
                    }
                  >
                    {/* Meta Header */}
                    <View class="flex-row items-center justify-between gap-2">
                      <View class="flex-row items-center gap-2 flex-1 min-w-0">
                        <If
                          when={isDocNote()}
                          else={
                            <View
                              class="rounded-full"
                              style={{ width: 6, height: 6, backgroundColor: pal().dot, flexShrink: 0 }}
                            />
                          }
                        >
                          <Ico icon={FileText} size={12.5} class={SIP_ACCENT.text} />
                        </If>
                        <If when={isFocused()}>
                          <View
                            testID={`highlight-focused-badge-${h().id}`}
                            class="rounded-md bg-sip-dot/15 px-2 py-0.5"
                          >
                            <Text class={`text-[10.5px] font-medium ${SIP_ACCENT.text}`}>
                              检索定位
                            </Text>
                          </View>
                        </If>
                        <View
                          class={
                            isDocNote()
                              ? "rounded-md bg-sip-dot/12 px-2 py-0.5"
                              : "rounded-md bg-muted/65 px-2 py-0.5"
                          }
                        >
                          <Text
                            class={
                              isDocNote()
                                ? `text-[10.5px] font-medium ${SIP_ACCENT.text}`
                                : "text-[10.5px] font-medium text-muted-foreground"
                            }
                          >
                            {kindLabel()}
                          </Text>
                        </View>
                        <Text class="line-clamp-1 text-[12px] text-muted-foreground flex-1">
                          {h().sourceAuthor ? `${h().sourceAuthor} · ` : ""}
                          {h().sourceTitle}
                        </Text>
                      </View>
                      <View class="flex-row items-center gap-2 shrink-0">
                        <If when={h().timeLabel !== ""}>
                          <Text class="text-[11px] font-mono text-sip-accent">
                            {h().timeLabel}
                          </Text>
                        </If>
                        <Text class="text-[11px] text-muted-foreground/80">
                          {formatRelativeTime(h().createdAt)}
                        </Text>
                      </View>
                    </View>

                    {/* Body: Markdown Document Note OR Editorial Highlight Quote */}
                    <If
                      when={isDocNote()}
                      else={
                        <View class="gap-2">
                          <View class="gap-1.5">
                            <If when={h().quoteOrig !== ""}>
                              <Text
                                class="text-[15.5px] leading-[27px] text-foreground"
                                style={{ fontFamily: activeFontFamily() }}
                              >
                                {h().quoteOrig}
                              </Text>
                            </If>
                            <If when={h().quoteZh !== ""}>
                              <Text
                                class="text-[13.5px] leading-[23px] text-muted-foreground"
                                style={{ fontFamily: activeFontFamily() }}
                              >
                                {h().quoteZh}
                              </Text>
                            </If>
                          </View>

                          <If when={cleanNote() !== ""}>
                            <View class="rounded-lg bg-muted/45 px-3.5 py-2.5 gap-1">
                              <Text class="text-[11px] font-medium text-muted-foreground">笔记</Text>
                              <MarkdownNoteView
                                markdown={cleanNote}
                                selectable
                                fontSize={() => 13.5}
                                fontFamily={activeFontFamily}
                              />
                            </View>
                          </If>
                        </View>
                      }
                    >
                      <TextView
                        markdown={cleanNote() || h().note || ""}
                        selectable
                        styles={{
                          root: {
                            fontSize: 15,
                            lineHeight: 25,
                            fontFamily: activeFontFamily(),
                          },
                          paragraph: { marginBottom: 6 },
                        }}
                        class="text-foreground"
                      />
                    </If>

                    <If when={userTags().length > 0}>
                      <View class="flex-row flex-wrap gap-1.5">
                        <Each of={userTags()}>
                          {(tg) => (
                            <View
                              onPress={() => {
                                activeTagFilter.set(tg());
                                displayLimit.set(PAGE_SIZE);
                              }}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class="rounded-md bg-secondary/75 px-2 py-0.5 hover:bg-muted active:opacity-75"
                            >
                              <Text class="text-[11px] text-muted-foreground">#{tg()}</Text>
                            </View>
                          )}
                        </Each>
                      </View>
                    </If>

                    {/* Quiet Ghost Action Footer */}
                    <View class="flex-row items-center justify-between pt-2 border-t border-border/45">
                      <View class="flex-row items-center gap-1">
                        <If when={!isDocNote()}>
                          <View
                            onPress={() =>
                              openPosterForQuote({
                                quoteOrig: h().quoteOrig,
                                quoteZh: h().quoteZh,
                                showTitle: h().sourceAuthor || "Sip · 细品",
                                episodeTitle: h().sourceTitle,
                                timeLabel: h().timeLabel,
                                shareUrl: h().sourceUrl,
                              })
                            }
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="flex-row items-center gap-1.5 rounded-md px-2 py-1 hover:bg-muted active:opacity-75"
                          >
                            <Ico icon={ImageIcon} size={12} class={SIP_ACCENT.icon} />
                            <Text class="text-[11.5px] font-medium text-foreground">
                              {t("highlights.makePoster")}
                            </Text>
                          </View>
                        </If>
                        <View
                          onPress={() => {
                            const cn = cleanNote();
                            const text = isDocNote()
                              ? [h().sourceTitle ? `## ${h().sourceTitle}` : "", cn || h().note]
                                  .filter(Boolean)
                                  .join("\n\n")
                              : [h().quoteOrig, h().quoteZh, cn ? `—— ${cn}` : ""]
                                  .filter(Boolean)
                                  .join("\n");
                            void Clipboard.write({ text });
                            notify("已复制笔记内容");
                          }}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="flex-row items-center gap-1 rounded-md px-2 py-1 hover:bg-muted active:opacity-75"
                        >
                          <Ico icon={Copy} size={11.5} class="text-muted-foreground" />
                          <Text class="text-[11.5px] text-muted-foreground">
                            {t("highlights.copy")}
                          </Text>
                        </View>
                        <If
                          when={
                            !!h().sourceUrl ||
                            (!!h().sourceId &&
                              ["media", "obsidian", "article"].includes(h().sourceKind))
                          }
                        >
                          <View
                            testID={"quote-source-" + h().id}
                            onPress={() => void openSource(h())}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="flex-row items-center gap-1 rounded-md px-2 py-1 hover:bg-muted active:opacity-75"
                          >
                            <Ico icon={ExternalLink} size={11.5} class="text-muted-foreground" />
                            <Text class="text-[11.5px] text-muted-foreground">
                              {h().sourceKind === "media" && h().sourceId
                                ? t("highlights.backToEpisode")
                                : h().sourceUrl.startsWith("sip://book/")
                                  ? t("highlights.backToBook")
                                  : isDocNote() ||
                                      ((h().sourceKind === "article" ||
                                        h().sourceKind === "obsidian") &&
                                        !!h().sourceId)
                                    ? "回到原文"
                                    : t("highlights.viewSource")}
                            </Text>
                          </View>
                        </If>
                      </View>
                      <View
                        onPress={() => void deleteHighlightById(h().id)}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="p-1.5 rounded-md opacity-55 hover:opacity-100 hover:bg-destructive/10 active:opacity-75"
                      >
                        <Ico icon={Trash2} size={13} class="text-muted-foreground" />
                      </View>
                    </View>
                  </View>
            </View>
          </View>
        );
      }}
      </List>
    </View>
  );
}
