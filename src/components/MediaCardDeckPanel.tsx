/**
 * [INPUT]: Popup 在根层显示菜单。SIP_ACCENT 提供品牌橙。depends on ArtControls, nsh primitives (Dialog, cleanup, computed, effect, Image, Scroll, signal, Text, View), sipApi, appStore (cardDeckNavTick, companionPrefs, hasAiReady, isProviderReadyInSettings, localAgents, notify, openSettingsPage, previewSession, sipSettings, startAiStreamPoll, unifiedSettings), Icons, SipAiCraftStage, SipArt (SipSpinner), SipButton, SipEmptyState
 * [OUTPUT]: exports MediaCardDeckPanel and clearCardDeckMemoryCache unified full-width Joka-style 3:4 Xiaohongshu multi-slide workspace for Media Episodes, RSS Articles, Social Posts, and Preview Clips (honoring cardsProvider/cardsModel scenario routing, configurable target card count or unlimited auto mode, live CLI queue/progress & cancellation, anti-fallback cache healing, keyboard ←/→ paging, and full-screen Lightbox)
 * [POS]: Inline "卡片" tab inside both MediaCompanionPanel and ArticleReader right inspector
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Popup, popupAnchor } from "./Popup";
import { SIP_ACCENT } from "../utils/tokens";
import { cleanup, computed, effect, Image, Scroll, signal, Text, View } from "nsh";
import {
  ArtFonts,
  CARD_COUNT_MAX,
  CARD_COUNT_MIN,
  CARD_COUNT_PRESETS,
  DEFAULT_THEMES,
  isPresetCardCount,
  normalizeCardTargetCount,
  type JokaThemeInfo,
} from "./ArtControls";
import { Dialog, Input } from "nsh/base";
import { sipApi } from "../api/client";
import {
  cardDeckNavTick,
  companionPrefs,
  escapeDismissTick,
  hasAiReady,
  isProviderReadyInSettings,
  lightboxActive,
  lightboxNavTick,
  localAgents,
  notify,
  notifyFileSaved,
  openSettingsPage,
  previewSession,
  sipSettings,
  startAiStreamPoll,
  unifiedSettings,
} from "../store/appStore";
import type { RssArticle } from "../types";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Feather,
  FolderOpen,
  Ico,
  Maximize2,
  RefreshCw,
  Shuffle,
  X,
} from "./Icons";
import { SipAiCraftStage } from "./SipAiCraftStage";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipEmptyState } from "./SipEmptyState";

interface XhsSlideItem {
  kind: "cover" | "point" | "summary";
  kicker?: string;
  title: string;
  subtitle?: string;
  bullets: string[];
  quote?: string;
  timestamp?: string;
  imageUrl?: string;
}

interface CachedCardDeck {
  slides: XhsSlideItem[];
  images: string[];
  themeId: string;
  fontId: string;
  aspectRatio?: string;
  targetCount: number | null;
  currentIdx: number;
  showTitle: string;
  episodeTitle: string;
  sourceLabel: string;
  isFallback: boolean;
  engineKey: string;
}

// Session-level LRU cache so switching tabs or revisiting articles/episodes opens cards in 0ms with zero spinner
const DECK_MEMORY_CACHE = new Map<string, CachedCardDeck>();

export function clearCardDeckMemoryCache() {
  DECK_MEMORY_CACHE.clear();
}

function isFallbackSourceLabel(src: string): boolean {
  if (!src) return false;
  return (
    !src.startsWith("AI 提炼") &&
    src !== "本地缓存" &&
    src !== "社区共享"
  );
}

function rememberDeck(key: string, entry: CachedCardDeck) {
  if (DECK_MEMORY_CACHE.has(key)) DECK_MEMORY_CACHE.delete(key);
  DECK_MEMORY_CACHE.set(key, entry);
  if (DECK_MEMORY_CACHE.size > 24) {
    const oldest = DECK_MEMORY_CACHE.keys().next().value;
    if (oldest) DECK_MEMORY_CACHE.delete(oldest);
  }
}

export function MediaCardDeckPanel(props: {
  episodeId?: () => string;
  articleId?: () => string;
  article?: () => RssArticle | null;
  sourceKind?: "episode" | "article";
}) {
  const kind = () => props.sourceKind ?? (props.articleId ? "article" : "episode");
  const targetId = () => (kind() === "article" ? props.articleId?.() ?? "" : props.episodeId?.() ?? "");

  const slides = signal<XhsSlideItem[]>([]);
  const images = signal<string[]>([]);
  const themes = signal<JokaThemeInfo[]>(DEFAULT_THEMES);
  const activeTheme = signal<string>("ink");
  const activeFont = signal<string>("auto");
  const ratioOverride = signal<string | null>(null);
  const activeRatio = computed(() => ratioOverride() ?? sipSettings().cardAspectRatio ?? "3:4");
  const countOverride = signal<number | null | undefined>(undefined);
  const activeTargetCount = computed<number | null>(() =>
    countOverride() !== undefined
      ? normalizeCardTargetCount(countOverride()!)
      : normalizeCardTargetCount(sipSettings().cardTargetCount)
  );
  const loadedTargetCount = signal<number | null>(null);
  const customCountOpen = signal(false);
  const customCountInput = signal("");
  const isCustomCountActive = computed(
    () =>
      customCountOpen() ||
      (activeTargetCount() !== null && !isPresetCardCount(activeTargetCount()))
  );
  const activeBrandMode = computed(() => sipSettings().cardBrandMode ?? "auto");
  const activeBrandText = computed(() => sipSettings().cardBrandText ?? "");
  const numericAspectRatio = computed(() => {
    switch (activeRatio()) {
      case "4:5":
        return 4 / 5;
      case "1:1":
        return 1;
      case "16:9":
        return 16 / 9;
      case "9:16":
        return 9 / 16;
      default:
        return 3 / 4;
    }
  });
  const currentIdx = signal(0);
  const showTitle = signal("");
  const episodeTitle = signal("");
  const sourceLabel = signal("");
  const lightboxOpen = signal(false);
  const moreStylesOpenAnchor = popupAnchor();
  const moreStylesOpen = signal(false);

  // Show 4 primary styles inline; if user picked one of the other 4, slot it into the 4th pill so active style is always visible!
  const visibleThemes = () => {
    const all = themes();
    if (all.length <= 4) return all;
    const primaryIds = ["ink", "museum", "obsidian", "peach"];
    const primary = primaryIds
      .map((id) => all.find((t) => t.id === id))
      .filter((t): t is JokaThemeInfo => Boolean(t));
    const cur = activeTheme();
    if (!primary.some((t) => t.id === cur)) {
      const activeObj = all.find((t) => t.id === cur);
      if (activeObj && primary.length >= 4) {
        return [...primary.slice(0, 3), activeObj];
      }
    }
    return primary.slice(0, 4);
  };

  const generating = signal(false);
  const notGenerated = signal(false);
  const rendering = signal(false);
  const exporting = signal(false);
  const exportedDir = signal<string | null>(null);
  const errorMsg = signal<string | null>(null);
  const aiWarning = signal<string | null>(null);
  const queueStatus = signal("");
  const streamChars = signal(0);

  let activeStreamKey: string | null = null;
  let stopStreamPoll: (() => void) | null = null;
  let lastTargetKey: string | null = null;
  let lastEngineKey = "";
  let loadSeq = 0;
  let renderSeq = 0;
  let lastNavN = cardDeckNavTick().n;
  let lastLightboxNavN = lightboxNavTick().n;
  let lastEscTick = escapeDismissTick();

  const resolvedCardsEngine = computed(() => {
    const u = unifiedSettings();
    const sub = (u?.subcast ?? {}) as Record<string, unknown>;
    const savedProvs =
      (sub.providers as Record<string, Record<string, unknown>> | undefined) ?? {};
    const cardsP = typeof sub.cardsProvider === "string" ? sub.cardsProvider.trim() : "";
    const defP =
      typeof sub.defaultProvider === "string" && sub.defaultProvider.trim()
        ? sub.defaultProvider.trim()
        : "deepseek";
    const useCardsP =
      Boolean(cardsP) &&
      (isProviderReadyInSettings(u, cardsP) || !isProviderReadyInSettings(u, defP));
    const pid = useCardsP ? cardsP : defP;
    const ready = isProviderReadyInSettings(u, pid);
    const cardsM = typeof sub.cardsModel === "string" ? sub.cardsModel.trim() : "";
    const defM = typeof sub.defaultModel === "string" ? sub.defaultModel.trim() : "";
    const savedM =
      typeof savedProvs[pid]?.model === "string" ? String(savedProvs[pid].model).trim() : "";
    const preset = u?.providers?.find((x) => x.id === pid);
    const mdl = (useCardsP ? cardsM : cardsM || defM) || savedM || preset?.model || "";
    let name = pid;
    if (pid.startsWith("cli-")) {
      name = localAgents().find((a) => a.id === pid)?.name || pid.replace(/^cli-/, "");
    } else if (preset?.name) {
      name = preset.name;
    }
    const label = mdl && mdl !== "default" ? `${name} · ${mdl}` : name;
    return { key: `${pid}|${mdl}`, label: label || "AI 引擎", ready };
  });

  cleanup(() => {
    stopStreamPoll?.();
    stopStreamPoll = null;
  });

  effect(() => {
    lightboxActive.set(lightboxOpen());
  });
  cleanup(() => lightboxActive.set(false));

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscTick) {
      lastEscTick = t;
      if (lightboxOpen()) {
        lightboxOpen.set(false);
      } else if (moreStylesOpen()) {
        moreStylesOpen.set(false);
      }
    }
  });

  function deckCacheKey(k: string, id: string, count: number | null) {
    return `${k}:${id}:${count ?? "auto"}`;
  }

  function syncMemoryCache() {
    const count = loadedTargetCount();
    const key = deckCacheKey(kind(), targetId(), count);
    if (!targetId() || slides().length === 0 || images().length === 0) return;
    if (aiWarning()) return;
    rememberDeck(key, {
      slides: slides(),
      images: images(),
      themeId: activeTheme(),
      fontId: activeFont(),
      aspectRatio: activeRatio(),
      targetCount: count,
      currentIdx: currentIdx(),
      showTitle: showTitle(),
      episodeTitle: episodeTitle(),
      sourceLabel: sourceLabel(),
      isFallback: isFallbackSourceLabel(sourceLabel()),
      engineKey: resolvedCardsEngine().key,
    });
  }

  function stepSlide(dir: -1 | 1) {
    const total = images().length;
    if (total <= 1) return;
    currentIdx.set((currentIdx() + dir + total) % total);
    syncMemoryCache();
  }

  // Global keyboard ← / → paging (works both inline in Cards tab and in Lightbox!)
  effect(() => {
    const tick = cardDeckNavTick();
    if (tick.n !== lastNavN) {
      lastNavN = tick.n;
      stepSlide(tick.dir);
    }
  });
  effect(() => {
    const tick = lightboxNavTick();
    if (tick.n !== lastLightboxNavN) {
      lastLightboxNavN = tick.n;
      if (lightboxOpen()) {
        stepSlide(tick.dir);
      }
    }
  });

  async function renderDeck(
    list: XhsSlideItem[],
    themeId: string,
    fontId: string,
    sTitle: string,
    epTitle: string
  ) {
    if (list.length === 0) return;
    const reqRender = ++renderSeq;
    const reqTarget = targetId();
    const reqRatio = activeRatio();
    rendering.set(true);
    try {
      const res = await sipApi.renderXhsSlides({
        slides: list,
        themeId,
        fontId,
        showTitle: sTitle,
        episodeTitle: epTitle,
        aspectRatio: reqRatio,
        brandMode: activeBrandMode(),
        brandText: activeBrandText(),
      });
      if (reqRender !== renderSeq || targetId() !== reqTarget) return;
      images.set(res.images);
      activeTheme.set(res.themeId);
      exportedDir.set(null);
      syncMemoryCache();
    } catch (e) {
      if (reqRender === renderSeq && targetId() === reqTarget) {
        errorMsg.set(`渲染卡片失败：${String(e)}`);
      }
    } finally {
      if (reqRender === renderSeq) rendering.set(false);
    }
  }

  async function loadDeck(id: string, regenerate = false, fast = false, cacheOnly = false) {
    if (!id) return;
    const reqSeq = ++loadSeq;
    const currentKind = kind();
    const reqCount = activeTargetCount();
    stopStreamPoll?.();
    stopStreamPoll = null;
    queueStatus.set("");
    streamChars.set(0);
    if (!cacheOnly) {
      generating.set(true);
      aiWarning.set(null);
    }
    notGenerated.set(false);
    errorMsg.set(null);
    exportedDir.set(null);
    if (regenerate) {
      DECK_MEMORY_CACHE.delete(deckCacheKey(currentKind, id, reqCount));
      images.set([]);
    }
    const streamKey =
      !cacheOnly && !fast ? `xhs:${currentKind}:${id}:${Date.now()}` : undefined;
    activeStreamKey = streamKey ?? null;
    if (streamKey) {
      stopStreamPoll = startAiStreamPoll(
        streamKey,
        (txt) => {
          if (reqSeq === loadSeq) streamChars.set(txt.length);
        },
        (st) => {
          if (reqSeq === loadSeq) queueStatus.set(st);
        },
        180
      );
    }
    try {
      const curArt = props.article?.();
      const articleSnap =
        currentKind === "article" &&
        curArt &&
        curArt.id === id &&
        (Boolean(previewSession()) || curArt.sourceId.startsWith("preview") || curArt.id.startsWith("clip:"))
          ? curArt
          : undefined;
      const res =
        currentKind === "article"
          ? await sipApi.generateArticleXhsSlides(
              id,
              regenerate,
              undefined,
              undefined,
              fast,
              cacheOnly,
              articleSnap,
              streamKey,
              reqCount
            )
          : await sipApi.generateXhsSlides(
              id,
              regenerate,
              undefined,
              undefined,
              fast,
              cacheOnly,
              streamKey,
              reqCount
            );
      if (reqSeq !== loadSeq || targetId() !== id) return;
      if (res.themes && res.themes.length > 0) {
        themes.set(res.themes);
      }
      if (res.notGenerated || res.slides.length === 0) {
        slides.set([]);
        images.set([]);
        showTitle.set(res.showTitle);
        episodeTitle.set(res.episodeTitle);
        loadedTargetCount.set(reqCount);
        notGenerated.set(true);
        return;
      }
      const warn = typeof res.aiWarning === "string" && res.aiWarning.trim() ? res.aiWarning.trim() : null;
      aiWarning.set(warn);
      if (warn) {
        notify(warn, "error");
      }
      slides.set(res.slides);
      showTitle.set(res.showTitle);
      episodeTitle.set(res.episodeTitle);
      sourceLabel.set(res.source);
      loadedTargetCount.set(reqCount);
      currentIdx.set(0);
      await renderDeck(res.slides, activeTheme(), activeFont(), res.showTitle, res.episodeTitle);
    } catch (e) {
      if (reqSeq === loadSeq) {
        const msg = String(e);
        if (msg.includes("已取消")) {
          if (images().length === 0) notGenerated.set(true);
        } else {
          errorMsg.set(msg);
        }
      }
    } finally {
      if (reqSeq === loadSeq) {
        stopStreamPoll?.();
        stopStreamPoll = null;
        activeStreamKey = null;
        queueStatus.set("");
        streamChars.set(0);
        generating.set(false);
      }
    }
  }

  effect(() => {
    const id = targetId();
    const baseKey = `${kind()}:${id}`;
    const eng = resolvedCardsEngine();
    if (id && baseKey !== lastTargetKey) {
      lastTargetKey = baseKey;
      lastEngineKey = eng.key;
      countOverride.set(undefined);
      customCountOpen.set(false);
      exportedDir.set(null);
      lightboxOpen.set(false);
      errorMsg.set(null);
      aiWarning.set(null);
      notGenerated.set(false);
      const wantCount = normalizeCardTargetCount(sipSettings().cardTargetCount);
      const cacheKey = deckCacheKey(kind(), id, wantCount);
      const cached = DECK_MEMORY_CACHE.get(cacheKey);
      const staleFallback = Boolean(cached?.isFallback && eng.ready && cached.engineKey !== eng.key);
      if (cached && cached.images.length > 0 && !staleFallback) {
        slides.set(cached.slides);
        images.set(cached.images);
        activeTheme.set(cached.themeId);
        activeFont.set(cached.fontId);
        if (cached.aspectRatio) ratioOverride.set(cached.aspectRatio);
        loadedTargetCount.set(cached.targetCount);
        currentIdx.set(Math.min(cached.currentIdx, cached.images.length - 1));
        showTitle.set(cached.showTitle);
        episodeTitle.set(cached.episodeTitle);
        sourceLabel.set(cached.sourceLabel);
        return;
      }
      if (staleFallback) {
        DECK_MEMORY_CACHE.delete(cacheKey);
      }
      slides.set([]);
      images.set([]);
      loadedTargetCount.set(wantCount);
      currentIdx.set(0);
      const shouldAuto = Boolean(sipSettings().autoGenerateCards);
      void loadDeck(id, false, false, !shouldAuto);
      return;
    }
    if (
      id &&
      eng.key !== lastEngineKey &&
      eng.ready &&
      !generating() &&
      isFallbackSourceLabel(sourceLabel())
    ) {
      lastEngineKey = eng.key;
      DECK_MEMORY_CACHE.delete(deckCacheKey(kind(), id, loadedTargetCount()));
      const shouldAuto = Boolean(sipSettings().autoGenerateCards);
      void loadDeck(id, false, false, !shouldAuto);
    }
  });

  function switchTheme(themeId: string) {
    if (rendering()) return;
    moreStylesOpen.set(false);
    activeTheme.set(themeId);
    exportedDir.set(null);
    if (!generating() && slides().length > 0) {
      void renderDeck(slides(), themeId, activeFont(), showTitle(), episodeTitle());
    }
  }

  function switchFont(fontId: string) {
    if (rendering()) return;
    activeFont.set(fontId);
    exportedDir.set(null);
    if (!generating() && slides().length > 0) {
      void renderDeck(slides(), activeTheme(), fontId, showTitle(), episodeTitle());
    }
  }

  function shuffleStyle() {
    const list = themes();
    if (list.length <= 1 || rendering() || generating()) return;
    const candidates = list.filter((t) => t.id !== activeTheme());
    const pick = candidates[Math.floor(Math.random() * candidates.length)] ?? list[0];
    switchTheme(pick.id);
    notify(`已随机切换为「${pick.name}」`);
  }

  async function exportAll() {
    if (exporting() || slides().length === 0) return;
    exporting.set(true);
    try {
      const res = await sipApi.exportXhsSlides({
        slides: slides(),
        themeId: activeTheme(),
        fontId: activeFont(),
        showTitle: showTitle(),
        episodeTitle: episodeTitle(),
        aspectRatio: activeRatio(),
        brandMode: activeBrandMode(),
        brandText: activeBrandText(),
        exportDir: companionPrefs().cardExportDir || undefined,
      });
      exportedDir.set(res.dir);
      notifyFileSaved(`已导出全部 ${res.count} 张高清卡片`, res.dir);
    } catch (e) {
      notify(`导出失败：${String(e)}`, "error");
    } finally {
      exporting.set(false);
    }
  }

  return (
    <View class="flex-1 flex-col overflow-hidden bg-muted/60">
      {/* Ultra-Clean Single-Row Style Bar (All templates, fonts & ratios tucked into one crisp Popup) */}
      <View class="px-3.5 py-2 border-b border-border/80 bg-sip-companion flex-row items-center justify-between gap-2">
        <View class="relative flex-row items-center gap-1.5 min-w-0">
          <View
            ref={moreStylesOpenAnchor.ref}
            onPress={() => moreStylesOpen.update((v) => !v)}
            role="button"
            accessibilityLabel="切换卡片风格、字体与比例"
            style={{ cursor: "pointer" }}
            class={
              moreStylesOpen()
                ? "flex-row items-center gap-1.5 rounded-lg bg-secondary border border-border px-2.5 py-1 active:opacity-75"
                : "flex-row items-center gap-1.5 rounded-lg border border-border/80 bg-card hover:bg-secondary/60 px-2.5 py-1 active:opacity-75"
            }
          >
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor:
                  themes().find((t) => t.id === activeTheme())?.accent || "#2D6A4F",
              }}
            />
            <Text class="text-[11.5px] font-medium text-foreground">
              {themes().find((t) => t.id === activeTheme())?.name || "远山墨韵"}
            </Text>
            <If when={activeTargetCount() !== null}>
              <Text class="text-[10.5px] text-muted-foreground">
                · {activeTargetCount()} 张
              </Text>
            </If>
            <Ico icon={ChevronDown} size={11} class="text-muted-foreground" />
          </View>

          <If when={isFallbackSourceLabel(sourceLabel()) && !generating() && !(rendering() && images().length === 0)}>
            <Text class="line-clamp-1 text-[10.5px] text-amber-600 dark:text-amber-400">本地兜底</Text>
          </If>

          <If when={moreStylesOpen()}>
            <Popup anchor={moreStylesOpenAnchor} close={() => moreStylesOpen.set(false)}>
              <View style={{ width: 292 }} class="rounded-xl border border-border bg-card p-3 shadow-xl gap-2.5">
                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">风格模板</Text>
                  <View
                    onPress={() => moreStylesOpen.set(false)}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="p-0.5 rounded hover:bg-accent"
                  >
                    <Ico icon={X} size={12} class="text-muted-foreground" />
                  </View>
                </View>
                <View class="flex-row flex-wrap gap-1.5">
                  <Each of={themes()}>
                    {(t) => {
                      const selected = () => activeTheme() === t().id;
                      return (
                        <View
                          onPress={() => {
                            if (rendering()) return;
                            switchTheme(t().id);
                          }}
                          role="button"
                          accessibilityState={{ disabled: rendering() }}
                          style={{ cursor: rendering() ? "not-allowed" : "pointer" }}
                          class={
                            rendering()
                              ? selected()
                                ? "flex-row items-center gap-1.5 rounded-lg bg-primary/70 border border-transparent px-2.5 py-1 opacity-70"
                                : "flex-row items-center gap-1.5 rounded-lg border border-border bg-muted px-2.5 py-1 opacity-55"
                              : selected()
                                ? "flex-row items-center gap-1.5 rounded-lg bg-primary border border-transparent px-2.5 py-1 active:opacity-75"
                                : "flex-row items-center gap-1.5 rounded-lg border border-border bg-muted hover:bg-accent px-2.5 py-1 active:opacity-75"
                          }
                        >
                          <View
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: 4,
                              backgroundColor: t().accent,
                            }}
                          />
                          <Text
                            class={
                              selected()
                                ? "text-[11px] font-medium text-primary-foreground"
                                : "text-[11px] text-[#3F3D39] dark:text-[#D0CCC3]"
                            }
                          >
                            {t().name}
                          </Text>
                          <Text
                            class={
                              selected()
                                ? "text-[9.5px] text-white/65 dark:text-[#181715]/60"
                                : "text-[9.5px] text-[#9A958E]"
                            }
                          >
                            {t().tag}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>

                <View class="pt-2 border-t border-border gap-1.5">
                  <Text class="text-[11px] font-medium text-muted-foreground">字体</Text>
                  <ArtFonts value={activeFont} change={switchFont} />
                </View>

                <View class="pt-2 border-t border-border gap-1.5">
                  <Text class="text-[11px] font-medium text-muted-foreground">比例</Text>
                  <View class="flex-row flex-wrap gap-1">
                    {(["3:4", "4:5", "1:1", "16:9", "9:16"] as const).map((r) => {
                      const active = () => activeRatio() === r;
                      return (
                        <View
                          testID={`card-ratio-opt-${r}`}
                          onPress={() => {
                            if (rendering()) return;
                            ratioOverride.set(r);
                            exportedDir.set(null);
                            moreStylesOpen.set(false);
                            if (slides().length > 0) {
                              void renderDeck(slides(), activeTheme(), activeFont(), showTitle(), episodeTitle());
                            }
                          }}
                          role="button"
                          style={{ cursor: rendering() ? "not-allowed" : "pointer" }}
                          class={
                            active()
                              ? "rounded-md bg-primary border border-transparent px-2 py-0.5 active:opacity-75"
                              : "rounded-md border border-border bg-muted hover:bg-accent px-2 py-0.5 active:opacity-75"
                          }
                        >
                          <Text
                            class={
                              active()
                                ? "text-[10.5px] font-mono font-medium text-primary-foreground"
                                : "text-[10.5px] font-mono text-muted-foreground"
                            }
                          >
                            {r}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                </View>

                <View class="pt-2 border-t border-border gap-1.5">
                  <View class="flex-row items-center justify-between">
                    <Text class="text-[11px] font-medium text-muted-foreground">生成张数</Text>
                    <Text class="text-[10px] text-muted-foreground">
                      {activeTargetCount() !== null ? `当前 ${activeTargetCount()} 张` : "按内容自动"}
                    </Text>
                  </View>
                  <View class="flex-row flex-wrap gap-1">
                    {CARD_COUNT_PRESETS.map((opt) => {
                      const active = () => !customCountOpen() && activeTargetCount() === opt.value;
                      return (
                        <View
                          testID={`card-count-opt-${opt.id}`}
                          onPress={() => {
                            customCountOpen.set(false);
                            countOverride.set(opt.value);
                          }}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            active()
                              ? "rounded-md bg-primary border border-transparent px-2 py-0.5 active:opacity-75"
                              : "rounded-md border border-border bg-muted hover:bg-accent px-2 py-0.5 active:opacity-75"
                          }
                        >
                          <Text
                            class={
                              active()
                                ? "text-[10.5px] font-medium text-primary-foreground"
                                : "text-[10.5px] text-muted-foreground"
                            }
                          >
                            {opt.label}
                          </Text>
                        </View>
                      );
                    })}
                    <View
                      testID="card-count-opt-custom"
                      onPress={() => {
                        const cur = activeTargetCount();
                        if (cur !== null) customCountInput.set(String(cur));
                        customCountOpen.set(true);
                      }}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        isCustomCountActive()
                          ? "rounded-md bg-primary border border-transparent px-2 py-0.5 active:opacity-75"
                          : "rounded-md border border-border bg-muted hover:bg-accent px-2 py-0.5 active:opacity-75"
                      }
                    >
                      <Text
                        class={
                          isCustomCountActive()
                            ? "text-[10.5px] font-medium text-primary-foreground"
                            : "text-[10.5px] text-muted-foreground"
                        }
                      >
                        {activeTargetCount() !== null && !isPresetCardCount(activeTargetCount())
                          ? `${activeTargetCount()} 张`
                          : "自定义"}
                      </Text>
                    </View>
                  </View>
                  <If when={isCustomCountActive()}>
                    <View class="flex-row items-center gap-1.5 pt-0.5">
                      <View class="flex-1 rounded-lg border border-border bg-muted px-2 py-1">
                        <Input
                          testID="card-count-custom-input"
                          value={customCountInput()}
                          placeholder={`${CARD_COUNT_MIN}–${CARD_COUNT_MAX}`}
                          onChange={(e) => customCountInput.set(e.value)}
                          class="text-[11px] text-foreground"
                        />
                      </View>
                      <SipButton
                        label="确定"
                        size="xs"
                        variant="secondary"
                        onPress={() => {
                          const parsed = parseInt(customCountInput().trim(), 10);
                          const clamped = Number.isFinite(parsed)
                            ? normalizeCardTargetCount(parsed)
                            : null;
                          if (clamped === null) {
                            notify(`请输入 ${CARD_COUNT_MIN} 到 ${CARD_COUNT_MAX} 之间的整数`, "error");
                            return;
                          }
                          customCountInput.set(String(clamped));
                          customCountOpen.set(false);
                          countOverride.set(clamped);
                        }}
                      />
                    </View>
                  </If>
                  <If when={slides().length > 0 && activeTargetCount() !== loadedTargetCount()}>
                    <View class="pt-1">
                      <SipButton
                        label={
                          activeTargetCount() !== null
                            ? `按 ${activeTargetCount()} 张重绘`
                            : "按不限张数重绘"
                        }
                        icon={RefreshCw}
                        size="xs"
                        variant="primary"
                        disabled={generating}
                        onPress={() => {
                          moreStylesOpen.set(false);
                          void loadDeck(targetId(), true, false);
                        }}
                      />
                    </View>
                  </If>
                </View>
              </View>
            </Popup>
          </If>
        </View>

        <View class="flex-row items-center gap-1" style={{ flexShrink: 0 }}>
          <SipButton
            label="换风格"
            icon={Shuffle}
            size="xs"
            variant="ghost"
            disabled={() => generating() || rendering() || slides().length === 0}
            onPress={shuffleStyle}
          />
          <SipButton
            label="重绘"
            loadingLabel="生成中…"
            icon={RefreshCw}
            size="xs"
            variant="ghost"
            loading={generating}
            onPress={() => void loadDeck(targetId(), true, false)}
          />
        </View>
      </View>

      {/* Main Full-Width 3:4 Card Stage (Zero side arrows stealing width; ←/→ keys page, click opens Lightbox!) */}
      <Scroll smoothWheel class="flex-1" contentClass="px-3.5 py-3.5 items-center gap-3">
        <If
          when={Boolean(errorMsg())}
          else={
            <If
              when={generating() || (rendering() && images().length === 0)}
              else={
                <If
                  when={images().length > 0}
                  else={
                    <View class="w-full py-6 items-center">
                      <SipEmptyState
                        compact
                        kind="cards"
                        title="知识卡片"
                        hint={notGenerated() ? "提炼核心观点，生成可分享图文卡片" : "正在检查缓存…"}
                      >
                        <SipButton
                          label={
                            activeTargetCount() !== null
                              ? `生成 ${activeTargetCount()} 张卡片`
                              : "生成卡片"
                          }
                          icon={Feather}
                          size="sm"
                          variant="primary"
                          loading={() => !notGenerated()}
                          loadingLabel="检查缓存中…"
                          onPress={() => void loadDeck(targetId(), false, false, false)}
                        />
                        <SipButton
                          label="自动生成"
                          size="sm"
                          variant="ghost"
                          onPress={() => openSettingsPage("ai")}
                        />
                      </SipEmptyState>
                    </View>
                  }
                >
                  <View class="w-full items-center gap-3">
                  <If when={Boolean(aiWarning())}>
                    <View class="w-full rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 px-3 py-2.5 gap-2">
                      <Text class="text-[11.5px] leading-relaxed text-amber-900 dark:text-amber-200">
                        {aiWarning()}
                      </Text>
                      <View class="flex-row items-center justify-end gap-1.5">
                        <SipButton
                          label="AI 设置"
                          size="xs"
                          variant="ghost"
                          onPress={() => openSettingsPage("ai")}
                        />
                        <SipButton
                          label="重试 AI 提炼"
                          icon={RefreshCw}
                          size="xs"
                          variant="secondary"
                          onPress={() => void loadDeck(targetId(), true, false)}
                        />
                      </View>
                    </View>
                  </If>
                  {/* Full-width 3:4 High-DPI Rendered Card (click anywhere on card to open Full-Screen Lightbox) */}
                  <View
                    onPress={() => lightboxOpen.set(true)}
                    role="button"
                    style={{ width: "100%", aspectRatio: numericAspectRatio(), cursor: "pointer" }}
                    class="rounded-2xl overflow-hidden border border-black/10 shadow-lg relative bg-white"
                  >
                    <If when={Boolean(images()[currentIdx()])}>
                      <Image
                        src={images()[currentIdx()]}
                        class="w-full h-full object-cover"
                      />
                    </If>

                    {/* Subtle top-right Lightbox hint pill */}
                    <View
                      class="absolute right-2.5 top-2.5 flex-row items-center gap-1 rounded-full px-2 py-1"
                      style={{ backgroundColor: "rgba(24,23,21,0.56)" }}
                    >
                      <Ico icon={Maximize2} size={11} class="text-white" />
                      <Text class="text-[10px] font-medium text-white">全屏</Text>
                    </View>

                    <If when={rendering()}>
                      <View class="absolute inset-0 items-center justify-center gap-2 bg-background/75">
                        <SipSpinner size={22} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.2)" />
                        <Text class="text-[11.5px] font-medium text-foreground">渲染新风格…</Text>
                      </View>
                    </If>
                  </View>

                  {/* Clean Gallery Pager Pill (< 1 / 12 >) — zero wrapping orphan numbers */}
                  <View class="flex-row items-center justify-center gap-2 pt-0.5">
                    <View
                      onPress={() => {
                        if (currentIdx() > 0) currentIdx.update((i) => i - 1);
                      }}
                      role="button"
                      accessibilityLabel="上一张卡片"
                      style={{ cursor: currentIdx() > 0 ? "pointer" : "default", width: 28, height: 28 }}
                      class={
                        currentIdx() > 0
                          ? "rounded-full border border-border bg-card items-center justify-center hover:bg-secondary active:opacity-75"
                          : "rounded-full border border-border/60 bg-card/60 items-center justify-center opacity-35"
                      }
                    >
                      <Ico icon={ChevronLeft} size={13} class="text-foreground" />
                    </View>

                    <View class="rounded-full border border-border/80 bg-card px-3 py-1">
                      <Text class="text-[11.5px] font-mono font-medium text-foreground">
                        {currentIdx() + 1} / {images().length}
                      </Text>
                    </View>

                    <View
                      onPress={() => {
                        if (currentIdx() < images().length - 1) currentIdx.update((i) => i + 1);
                      }}
                      role="button"
                      accessibilityLabel="下一张卡片"
                      style={{ cursor: currentIdx() < images().length - 1 ? "pointer" : "default", width: 28, height: 28 }}
                      class={
                        currentIdx() < images().length - 1
                          ? "rounded-full border border-border bg-card items-center justify-center hover:bg-secondary active:opacity-75"
                          : "rounded-full border border-border/60 bg-card/60 items-center justify-center opacity-35"
                      }
                    >
                      <Ico icon={ChevronRight} size={13} class="text-foreground" />
                    </View>
                  </View>
                </View>
                </If>
              }
            >
              <View class="w-full items-center justify-center py-6 px-1">
                <SipAiCraftStage
                  kind="cards"
                  modelLabel={resolvedCardsEngine().label}
                  subtitle={
                    streamChars() > 0
                      ? `已接收 AI 结构化草稿 ${streamChars()} 字…`
                      : undefined
                  }
                  queueStatus={queueStatus}
                  onCancel={() => {
                    loadSeq++;
                    const keyToCancel = activeStreamKey;
                    activeStreamKey = null;
                    stopStreamPoll?.();
                    stopStreamPoll = null;
                    queueStatus.set("");
                    streamChars.set(0);
                    if (keyToCancel) {
                      void sipApi.cancelAiJob({ requestId: keyToCancel });
                    }
                    generating.set(false);
                    if (images().length === 0) {
                      notGenerated.set(true);
                    }
                  }}
                />
              </View>
            </If>
          }
        >
          <View class="items-center justify-center py-16 gap-3 px-4">
            <Text class="text-[12.5px] text-red-700 dark:text-red-300 text-center">
              {errorMsg()}
            </Text>
            <View class="flex-row items-center gap-2">
              <If when={!hasAiReady()}>
                <SipButton
                  label="去配置 AI 模型"
                  size="sm"
                  variant="primary"
                  onPress={() => openSettingsPage("ai")}
                />
              </If>
              <SipButton
                label="重新尝试"
                size="sm"
                variant="secondary"
                onPress={() => void loadDeck(targetId(), false, false)}
              />
            </View>
          </View>
        </If>
      </Scroll>

      {/* Clean Minimal Export Footer (export path lives quietly in Settings!) */}
      <View class="px-3.5 py-2.5 border-t border-border bg-card flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-1.5">
          <If when={Boolean(exportedDir())}>
            <SipButton
              label="打开文件夹"
              icon={FolderOpen}
              size="xs"
              variant="secondary"
              onPress={() => sipApi.openSystemPath(exportedDir()!)}
            />
          </If>
        </View>
        <SipButton
          label={() => `导出全部 ${images().length || 0} 张`}
          loadingLabel="导出高清 PNG…"
          doneLabel={`已导出 ${images().length} 张`}
          icon={Download}
          size="sm"
          variant="primary"
          loading={exporting}
          done={() => Boolean(exportedDir())}
          disabled={() => images().length === 0 || generating() || rendering()}
          onPress={exportAll}
        />
      </View>

      {/* Full-Screen Immersive Lightbox Dialog (Esc or clicking outside card/controls closes; ← / → flips cards) */}
      <Dialog
        open={lightboxOpen() && images().length > 0}
        onOpenChange={(e) => {
          if (!e.open) lightboxOpen.set(false);
        }}
        animation="fade"
        backdropStyle={{ backgroundColor: "rgba(10, 10, 10, 0.92)" }}
        class="flex-1 relative"
      >
        {/* Full-screen click catcher behind interactive surfaces so any blank area dismisses Lightbox */}
        <View
          onPress={() => lightboxOpen.set(false)}
          focusable={false}
          class="absolute inset-0"
        />

        <View
          class="flex-1 flex-col justify-between p-6"
          style={{ pointerEvents: "box-none" }}
        >
          {/* Top Lightbox Header Bar */}
          <View
            class="w-full flex-row items-center justify-between gap-4"
            style={{ pointerEvents: "box-none" }}
          >
            <View
              class="flex-row items-center gap-3 min-w-0"
              style={{ maxWidth: "60%", pointerEvents: "auto" }}
              onPress={() => {}}
              focusable={false}
            >
              <Text class="line-clamp-1 text-[14px] font-medium text-white">
                {episodeTitle() || "卡片全屏预览"}
              </Text>
              <View class="rounded-full bg-white/14 px-2.5 py-0.5" style={{ flexShrink: 0 }}>
                <Text class="text-[11.5px] font-mono text-white/90">
                  {`${currentIdx() + 1} / ${images().length}`}
                </Text>
              </View>
            </View>

            <View
              class="flex-row items-center gap-2"
              style={{ pointerEvents: "auto" }}
              onPress={() => {}}
              focusable={false}
            >
              <View
                onPress={() => {
                  if (!rendering()) shuffleStyle();
                }}
                role="button"
                style={{ cursor: rendering() ? "default" : "pointer" }}
                class={
                  rendering()
                    ? "flex-row items-center gap-1.5 rounded-lg bg-white/10 border border-white/15 px-2.5 py-1 opacity-50"
                    : "flex-row items-center gap-1.5 rounded-lg bg-white/14 hover:bg-white/22 border border-white/20 active:opacity-75 px-2.5 py-1"
                }
              >
                <Ico icon={Shuffle} size={12} class="text-white" />
                <Text class="text-[11.5px] font-medium text-white">随机风格</Text>
              </View>
              <SipButton
                label={() => `导出全部 ${images().length} 张`}
                loadingLabel="导出中…"
                doneLabel="已导出"
                icon={Download}
                size="xs"
                variant="secondary"
                loading={exporting}
                done={() => Boolean(exportedDir())}
                onPress={exportAll}
              />
              <View
                onPress={() => lightboxOpen.set(false)}
                role="button"
                style={{ cursor: "pointer" }}
                class="w-8 h-8 rounded-full bg-white/14 hover:bg-white/24 active:opacity-75 items-center justify-center"
              >
                <Ico icon={X} size={16} class="text-white" />
              </View>
            </View>
          </View>

          {/* Center Full-HD Card Stage (blank space around card closes Lightbox) */}
          <View
            class="flex-1 w-full items-center justify-center py-4 min-h-0"
            style={{ pointerEvents: "box-none" }}
          >
            <View
              onPress={() => {}}
              focusable={false}
              class="rounded-2xl overflow-hidden shadow-2xl border border-white/12 relative bg-black"
              style={{ height: "100%", aspectRatio: numericAspectRatio(), maxWidth: "100%", pointerEvents: "auto" }}
            >
              <If when={Boolean(images()[currentIdx()])}>
                <Image
                  src={images()[currentIdx()]}
                  class="w-full h-full object-contain"
                />
              </If>
              <If when={rendering()}>
                <View
                  class="absolute inset-0 items-center justify-center gap-2"
                  style={{ backgroundColor: "rgba(18,18,16,0.56)" }}
                >
                  <SipSpinner size={26} color="#F59E0B" trackColor="rgba(255,255,255,0.22)" />
                  <Text class="text-[12px] font-medium text-white">正在切换风格…</Text>
                </View>
              </If>
            </View>
          </View>

          {/* Bottom Compact Lightbox Strip: Templates + Page Pills + Shortcut Hint */}
          <View class="w-full items-center gap-2.5" style={{ pointerEvents: "box-none" }}>
            <View
              class="flex-row flex-wrap items-center justify-center gap-1.5"
              style={{ pointerEvents: "auto" }}
              onPress={() => {}}
              focusable={false}
            >
              <Each of={themes()}>
                {(t) => {
                  const selected = () => activeTheme() === t().id;
                  return (
                    <View
                      onPress={() => switchTheme(t().id)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        selected()
                          ? "flex-row items-center gap-1 rounded-full bg-white px-2.5 py-1 active:opacity-75"
                          : "flex-row items-center gap-1 rounded-full bg-white/12 hover:bg-white/20 px-2.5 py-1 active:opacity-75"
                      }
                    >
                      <View
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: 4,
                          backgroundColor: t().accent,
                        }}
                      />
                      <Text
                        class={
                          selected()
                            ? "text-[11px] font-medium text-[#181715]"
                            : "text-[11px] text-white/85"
                        }
                      >
                        {t().name}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>

            <View
              class="flex-row flex-wrap items-center justify-center gap-1"
              style={{ pointerEvents: "auto" }}
              onPress={() => {}}
              focusable={false}
            >
              <Each of={images()}>
                {(_img, idx) => (
                  <View
                    onPress={() => currentIdx.set(idx())}
                    role="button"
                    style={{ cursor: "pointer", minWidth: 28 }}
                    class={
                      currentIdx() === idx()
                        ? "rounded-full bg-sip-dot px-2 py-0.5 items-center justify-center active:opacity-75"
                        : "rounded-full bg-white/14 hover:bg-white/24 px-2 py-0.5 items-center justify-center active:opacity-75"
                    }
                  >
                    <Text class="text-[11px] font-mono text-white">{idx() + 1}</Text>
                  </View>
                )}
              </Each>
            </View>

            <Text class="text-[11px] text-white/55" style={{ pointerEvents: "none" }}>
              ← / → 切换卡片 · 点击空白处或 Esc 退出全屏
            </Text>
          </View>
        </View>
      </Dialog>
    </View>
  );
}
