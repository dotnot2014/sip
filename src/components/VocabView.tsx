/**
 * [INPUT]: 助理通过栏目传入要核对的词条编号。WordCard 提供发音、原声、收藏出处与 fetchWordAtlasCached 词光富媒体缓存。VocabDetailDialog 提供点击生词行的沉浸式学习卡与上下词浏览。VocabSpellingStage 提供吸收 SubCast 节奏的拼写练习台。SIP_ACCENT 提供品牌橙。motion 提供按压缩放与色彩过渡。Popup/popupAnchor 提供统一导出与同步菜单。depends on nsh primitives (Clipboard, Image, List, Scroll, effect), Input from "nsh/base", sipApi, appStore, Icons, SipEmptyState、createReviewBlink
 * [OUTPUT]: exports VocabView integrated with subcast-core::vocab & word-atlas (三段式模式切换：闪卡复习 / 拼写练习 / 全部生词图鉴列表、可折叠查词面板、右侧缩略插画与筛选胶囊、点击弹详情学习卡、Anki/CSV 菜单)
 * [POS]: Dedicated Knowledge Studio view rendered inside KnowledgeHub (or standalone when sole tab) when activeChannel.mode === "vocab"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { fetchWordAtlasCached, PronounceButton, vocabSource } from "./WordCard";
import { VocabDetailDialog, vocabContextsOf, vocabMasteryLabel, vocabSourceKindLabel } from "./VocabDetailDialog";
import { VocabSpellingStage } from "./VocabSpellingStage";
import { sipButtonTransition, sipPressStyle } from "../utils/motion";
import { SIP_ACCENT, SIP_LAYOUT } from "../utils/tokens";
import { t } from "../utils/i18n";
import { Clipboard, computed, effect, Image, keymap, List, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import {
  activeChannel,
  commandOpen,
  escapeDismissTick,
  loadVocabBook,
  notify,
  notifyFileSaved,
  sidebarVisible,
  vocabBook,
  vocabLoading,
} from "../store/appStore";
import type { VocabLookupResult, VocabWord, WordAtlasBrief, WordAtlasEntry } from "../types";
import {
  ChevronDown,
  Copy,
  Download,
  GraduationCap,
  Ico,
  Keyboard,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "./Icons";
import { Popup, popupAnchor } from "./Popup";
import { openSipDialogCount } from "./SipDialog";
import { createReviewBlink } from "./SipPixelFriend";
import { SipButton } from "./SipButton";
import { SipEmptyState } from "./SipEmptyState";
import { SipTooltip } from "./SipTooltip";

const WORDS_PAGE_SIZE = 50;

export function VocabView(props: { embedded?: boolean } = {}) {
  const mode = signal<"review" | "spell" | "all">("review");
  const lookupOpen = signal(false);
  const lookupQuery = signal("");
  const lookupResult = signal<VocabLookupResult | null>(null);
  const lookupAtlas = signal<WordAtlasEntry | null>(null);
  const lookingUp = signal(false);
  const addingWord = signal(false);
  const manualMeaning = signal("");
  const manualSentence = signal("");

  const wordFilter = signal("");
  const statusFilter = signal<"all" | "due" | "mastered" | "illustrated">("all");
  const sourceFilter = signal<"all" | "web" | "reading" | "media">("all");
  const reviewCtxIdx = signal(0);
  const wordLimit = signal(WORDS_PAGE_SIZE);
  const exportMenuOpen = signal(false);
  const exportAnchor = popupAnchor();

  const blink = createReviewBlink();
  const revealed = signal(false);
  const ratingBusy = signal(false);
  const ankiSyncBusy = signal(false);
  const cardAtlas = signal<WordAtlasEntry | null>(null);
  const atlasBriefs = signal<Record<string, WordAtlasBrief>>({});
  const entry = activeChannel();
  const detailWordId = signal<string | null>(entry.mode === "vocab" ? entry.wordId || null : null);
  const spellFocusId = signal<string | null>(null);
  let cardAtlasTicket = 0;
  let lookupAtlasTicket = 0;
  let batchTicket = 0;

  const dueList = computed(() => vocabBook()?.due ?? []);
  const allWords = computed(() => vocabBook()?.words ?? []);
  const dueIdSet = computed(() => new Set(dueList().map((w) => w.id)));
  const stats = computed(
    () =>
      vocabBook()?.stats ?? {
        total: 0,
        dueCount: 0,
        masteredCount: 0,
        todayReviewed: 0,
      }
  );
  const currentCard = computed(() => dueList()[0] ?? null);
  const spellQueue = computed(() => (dueList().length > 0 ? dueList() : allWords()));

  const batchWordKey = computed(() =>
    Array.from(new Set(allWords().map((w) => w.word.trim().toLowerCase()).filter(Boolean)))
      .sort()
      .join("\0")
  );

  // Batch hydrate lightweight Word Atlas briefs only when viewing the All Words list
  let lastBatchKey = "";
  effect(() => {
    if (mode() !== "all") return;
    const key = batchWordKey();
    if (key === lastBatchKey) return;
    lastBatchKey = key;
    const ticket = ++batchTicket;
    if (!key) {
      atlasBriefs.set({});
      return;
    }
    const words = key.split("\0");
    void sipApi
      .lookupWordAtlasBatch(words)
      .then((res) => {
        if (ticket === batchTicket && res?.items) {
          atlasBriefs.set(res.items);
        }
      })
      .catch(() => {
        lastBatchKey = "";
      });
  });

  function briefFor(word: string): WordAtlasBrief | undefined {
    return atlasBriefs()[word.trim().toLowerCase()];
  }

  effect(() => {
    const term = currentCard()?.word?.trim() ?? "";
    const nextTerm = dueList()[1]?.word?.trim() ?? "";
    const ticket = ++cardAtlasTicket;
    cardAtlas.set(null);
    reviewCtxIdx.set(0);
    if (!term) return;
    void fetchWordAtlasCached(term).then((meta) => {
      if (ticket === cardAtlasTicket && meta.found) {
        cardAtlas.set(meta);
      }
    });
    if (nextTerm) {
      void fetchWordAtlasCached(nextTerm).catch(() => {});
    }
  });

  let lastVocabEsc = escapeDismissTick();
  effect(() => {
    const tick = escapeDismissTick();
    if (tick !== lastVocabEsc) {
      lastVocabEsc = tick;
      lookupOpen.set(false);
    }
  });

  effect(() => {
    if (activeChannel().mode !== "vocab" || mode() !== "review") return;
    const blocked = () =>
      lookupOpen() ||
      Boolean(detailWordId()) ||
      commandOpen() ||
      openSipDialogCount() > 0 ||
      ratingBusy();
    return keymap.bind(
      {
        space: () => {
          if (blocked() || !currentCard() || revealed()) return;
          revealed.set(true);
        },
        enter: () => {
          if (blocked() || !currentCard() || revealed()) return;
          revealed.set(true);
        },
        "1": () => {
          if (blocked() || !currentCard() || !revealed()) return;
          void handleRate(1);
        },
        "2": () => {
          if (blocked() || !currentCard() || !revealed()) return;
          void handleRate(2);
        },
        "3": () => {
          if (blocked() || !currentCard() || !revealed()) return;
          void handleRate(3);
        },
        "4": () => {
          if (blocked() || !currentCard() || !revealed()) return;
          void handleRate(4);
        },
      },
      { when: "notEditing" }
    );
  });

  const filteredWords = computed(() => {
    const q = wordFilter().trim().toLowerCase();
    const sf = statusFilter();
    const srcF = sourceFilter();
    const dueIds = dueIdSet();
    const briefs = atlasBriefs();
    return allWords().filter((w) => {
      if (sf === "due" && !dueIds.has(w.id)) return false;
      if (sf === "mastered" && vocabMasteryLabel(w).tone !== "mastered") return false;
      if (sf === "illustrated" && !briefs[w.word.trim().toLowerCase()]?.thumbUrl) return false;
      if (srcF !== "all") {
        const ctxs = vocabContextsOf(w);
        const matches = ctxs.some((c) => {
          const k = c.sourceKind ?? "";
          if (srcF === "web") return k === "web" || k === "youtube";
          if (srcF === "reading") return k === "article" || k === "book";
          if (srcF === "media") return k === "media";
          return true;
        });
        if (!matches) return false;
      }
      if (!q) return true;
      const ctxText = (w.contexts ?? []).map((c) => `${c.sentence} ${c.sentenceZh ?? ""} ${c.episodeTitle ?? ""}`).join(" ");
      return `${w.word} ${(w.forms ?? []).join(" ")} ${w.meaning} ${w.sentence} ${w.sentenceZh ?? ""} ${w.episodeTitle ?? ""} ${ctxText}`
        .toLowerCase()
        .includes(q);
    });
  });
  const pagedWords = computed(() => filteredWords().slice(0, wordLimit()));
  const remainingWords = computed(() =>
    Math.max(0, filteredWords().length - pagedWords().length)
  );

  const detailIndex = computed(() => {
    const id = detailWordId();
    if (!id) return -1;
    return filteredWords().findIndex((w) => w.id === id);
  });
  const detailWord = computed<VocabWord | null>(() => {
    const idx = detailIndex();
    if (idx >= 0) return filteredWords()[idx] ?? null;
    const id = detailWordId();
    return id ? allWords().find((w) => w.id === id) ?? null : null;
  });

  function openSpellForWord(w: VocabWord) {
    spellFocusId.set(w.id);
    mode.set("spell");
  }

  async function rateWordById(id: string, grade: 1 | 2 | 3 | 4) {
    try {
      const res = await sipApi.rateVocabWord(id, grade);
      vocabBook.set(res.book);
    } catch (e) {
      notify(`复习记录失败：${String(e)}`, "error");
    }
  }

  async function handleLookup() {
    const w = lookupQuery().trim();
    if (!w || lookingUp()) return;
    lookingUp.set(true);
    const ticket = ++lookupAtlasTicket;
    lookupAtlas.set(null);
    try {
      const res = await sipApi.lookupVocab(w);
      lookupResult.set(res);
      manualMeaning.set(res.source === "manual" ? "" : res.meaning);
      void fetchWordAtlasCached(res.word || w).then((meta) => {
        if (ticket === lookupAtlasTicket && meta.found) {
          lookupAtlas.set(meta);
        }
      });
    } catch (e) {
      notify(`查词失败：${String(e)}`, "error");
    } finally {
      lookingUp.set(false);
    }
  }

  async function handleAddWord() {
    if (addingWord()) return;
    const res = lookupResult();
    const word = (res?.word ?? lookupQuery()).trim();
    const meaning = manualMeaning().trim();
    if (!word) return;
    addingWord.set(true);
    try {
      const updated = await sipApi.addVocabWord({
        word,
        ipa: res?.ipa ?? "",
        meaning: meaning || "待补充释义",
        tag: res?.tag ?? "",
        sentence: manualSentence().trim(),
      });
      vocabBook.set(updated);
      lookupQuery.set("");
      lookupResult.set(null);
      manualMeaning.set("");
      manualSentence.set("");
      lookupOpen.set(false);
      notify(`已将「${word}」加入生词本`);
    } catch (e) {
      notify(`添加失败：${String(e)}`, "error");
    } finally {
      addingWord.set(false);
    }
  }

  async function handleRate(grade: 1 | 2 | 3 | 4) {
    const card = currentCard();
    if (!card || ratingBusy()) return;
    ratingBusy.set(true);
    try {
      const res = await sipApi.rateVocabWord(card.id, grade);
      vocabBook.set(res.book);
      if (mode() === "review" && res.book.due.length === 0 && res.book.stats.dueCount === 0) {
        blink.play();
      }
      revealed.set(false);
    } catch (e) {
      notify(`复习记录失败：${String(e)}`, "error");
    } finally {
      ratingBusy.set(false);
    }
  }

  async function handleDelete(id: string) {
    try {
      const updated = await sipApi.deleteVocabWord(id);
      vocabBook.set(updated);
      notify("已从生词本移除");
    } catch (e) {
      notify(`移除失败：${String(e)}`, "error");
    }
  }

  async function handleExportAnki() {
    exportMenuOpen.set(false);
    try {
      const res = await sipApi.exportVocabAnki();
      notifyFileSaved(`已导出 ${res.count} 张 Anki 卡片至：${res.path}`, res.path);
    } catch (e) {
      notify(`Anki 导出失败：${String(e)}`, "error");
    }
  }

  async function handleSyncAnkiConnect() {
    if (ankiSyncBusy()) return;
    ankiSyncBusy.set(true);
    try {
      const res = await sipApi.ankiSync({});
      notify(`已同步至 AnkiConnect（${res.deck}）：新增 ${res.added ?? 0} 词，跳过 ${res.skipped ?? 0} 词`);
      exportMenuOpen.set(false);
    } catch (e) {
      notify(String(e), "error");
    } finally {
      ankiSyncBusy.set(false);
    }
  }

  async function handleCopyCsv() {
    exportMenuOpen.set(false);
    try {
      const res = await sipApi.exportVocabCsv();
      await Clipboard.write({ text: res.csv });
      notify(`已复制 ${res.count} 条生词 CSV 到剪贴板`);
    } catch (e) {
      notify(`复制 CSV 失败：${String(e)}`, "error");
    }
  }

  return (
    <View testID="vocab-view" class="flex-1 bg-background flex-col overflow-hidden">
      {/* Standalone Header (only when not inside KnowledgeHub) */}
      <If when={!props.embedded}>
        <View
          desktop={{ windowDrag: true }}
          class="flex-row items-center justify-between pr-4 border-b border-border bg-background"
          style={{
            height: SIP_LAYOUT.TOP_BAR_H,
            paddingLeft: sidebarVisible() ? 16 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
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
            <Ico icon={GraduationCap} size={15} class={SIP_ACCENT.icon} />
            <Text class="text-[14.5px] font-semibold text-foreground">{t("vocab.title")}</Text>
          </View>
        </View>
      </If>

      {/* Single Unified Contextual Toolbar */}
      <View class="border-b border-border/60 bg-background px-8 py-2.5 items-center">
        <View class="w-full flex-row flex-wrap items-center justify-between gap-2.5" style={{ maxWidth: 880 }}>
          {/* Segmented Mode Switch */}
          <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
            <View
              testID="vocab-mode-review"
              onPress={() => mode.set("review")}
              role="button"
              style={{ cursor: "pointer", height: 24 }}
              class={
                mode() === "review"
                  ? "justify-center rounded-md bg-background px-3 shadow-xs"
                  : "justify-center rounded-md px-3 hover:bg-background/50 active:opacity-75"
              }
            >
              <Text
                class={
                  mode() === "review"
                    ? "text-[12px] font-medium text-foreground"
                    : "text-[12px] font-medium text-muted-foreground"
                }
              >
                {t("vocab.tabFlashcards", { n: stats().dueCount })}
              </Text>
            </View>
            <View
              testID="vocab-mode-spell"
              onPress={() => mode.set("spell")}
              role="button"
              style={{ cursor: "pointer", height: 24 }}
              class={
                mode() === "spell"
                  ? "justify-center rounded-md bg-background px-3 shadow-xs"
                  : "justify-center rounded-md px-3 hover:bg-background/50 active:opacity-75"
              }
            >
              <Text
                class={
                  mode() === "spell"
                    ? "text-[12px] font-medium text-foreground"
                    : "text-[12px] font-medium text-muted-foreground"
                }
              >
                {t("vocab.tabSpelling")}
              </Text>
            </View>
            <View
              testID="vocab-mode-all"
              onPress={() => mode.set("all")}
              role="button"
              style={{ cursor: "pointer", height: 24 }}
              class={
                mode() === "all"
                  ? "justify-center rounded-md bg-background px-3 shadow-xs"
                  : "justify-center rounded-md px-3 hover:bg-background/50 active:opacity-75"
              }
            >
              <Text
                class={
                  mode() === "all"
                    ? "text-[12px] font-medium text-foreground"
                    : "text-[12px] font-medium text-muted-foreground"
                }
              >
                {t("vocab.tabAllWords", { n: stats().total })}
              </Text>
            </View>
          </View>

          {/* Progress Caption + Lookup Toggle + Overflow Export/Sync Menu */}
          <View class="flex-row items-center gap-2.5">
            <Text class="text-[11.5px] text-muted-foreground">
              {t("vocab.todayProgress", { reviewed: stats().todayReviewed, mastered: stats().masteredCount })}
            </Text>

            <View
              testID="vocab-lookup-toggle"
              onPress={() => {
                if (lookupOpen() || lookupResult() !== null) {
                  lookupOpen.set(false);
                  lookupResult.set(null);
                } else {
                  lookupOpen.set(true);
                }
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-1 rounded-lg bg-primary px-2.5 py-1.5 hover:opacity-90 active:opacity-80"
            >
              <Ico
                icon={lookupOpen() || lookupResult() !== null ? X : Plus}
                size={12.5}
                class="text-primary-foreground"
              />
              <Text class="text-[12px] font-medium text-primary-foreground">
                {lookupOpen() || lookupResult() !== null ? t("vocab.closeLookup") : t("vocab.lookup")}
              </Text>
            </View>

            <View
              ref={exportAnchor.ref}
              testID="vocab-export-btn"
              onPress={() => exportMenuOpen.update((v) => !v)}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-1 rounded-lg border border-border/75 bg-card px-2.5 py-1.5 hover:bg-muted/60 active:opacity-75"
            >
              <Ico icon={Download} size={12.5} class="text-muted-foreground" />
              <Text class="text-[12px] text-foreground">{t("vocab.exportAndSync")}</Text>
              <Ico icon={ChevronDown} size={11.5} class="text-muted-foreground" />
            </View>
          </View>
        </View>
      </View>

      <If when={exportMenuOpen()}>
        <Popup anchor={exportAnchor} align="end" close={() => exportMenuOpen.set(false)}>
          <View
            class="rounded-xl border border-border bg-popover p-1.5 shadow-lg gap-0.5"
            style={{ width: 184 }}
          >
            <View
              onPress={() => void handleSyncAnkiConnect()}
              role="button"
              style={{ cursor: ankiSyncBusy() ? "default" : "pointer", opacity: ankiSyncBusy() ? 0.6 : 1 }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-muted/70 active:opacity-75"
            >
              <Ico icon={RefreshCw} size={13} class={SIP_ACCENT.icon} />
              <Text class="text-[12.5px] text-foreground">
                {ankiSyncBusy() ? t("stream.syncing") : t("vocab.syncAnki")}
              </Text>
            </View>
            <View
              onPress={() => void handleExportAnki()}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-muted/70 active:opacity-75"
            >
              <Ico icon={Download} size={13} class="text-muted-foreground" />
              <Text class="text-[12.5px] text-foreground">{t("vocab.exportAnki")}</Text>
            </View>
            <View
              onPress={() => void handleCopyCsv()}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-muted/70 active:opacity-75"
            >
              <Ico icon={Copy} size={13} class="text-muted-foreground" />
              <Text class="text-[12.5px] text-foreground">{t("vocab.copyCsv")}</Text>
            </View>
          </View>
        </Popup>
      </If>

      {/* Collapsible Quick Lookup & Add Word Drawer */}
      <If when={lookupOpen() || lookupResult() !== null}>
        <View class="border-b border-border/60 bg-muted/35 px-8 py-3.5 items-center">
          <View class="w-full gap-2.5" style={{ maxWidth: 880 }}>
            <View class="flex-row items-center gap-2">
              <View class="flex-1 flex-row items-center gap-2 rounded-lg border border-border/75 bg-card px-3 py-1.5">
                <Ico icon={Search} size={13} class="text-muted-foreground" />
                <Input
                  value={lookupQuery()}
                  placeholder="输入英文单词或短语…"
                  onChange={(e) => lookupQuery.set(e.value)}
                  onSubmit={() => void handleLookup()}
                  class="flex-1 text-[13px] text-foreground"
                />
              </View>
              <View
                onPress={() => void handleLookup()}
                role="button"
                style={{ cursor: lookingUp() ? "default" : "pointer", opacity: lookingUp() ? 0.65 : 1 }}
                class="rounded-lg bg-primary px-4 py-1.5 hover:opacity-90 active:opacity-80"
              >
                <Text class="text-[12px] font-medium text-primary-foreground">
                  {lookingUp() ? "查询中…" : "查询"}
                </Text>
              </View>
            </View>

            <If when={lookupResult()}>
              {(res) => (
                <View class="rounded-xl border border-border/75 bg-card p-3.5 gap-2.5">
                  <View class="flex-row items-start justify-between gap-3">
                    <View class="flex-row items-start gap-3 flex-1 min-w-0">
                      <If when={!!lookupAtlas()?.imagePath}>
                        <View class="rounded-lg overflow-hidden border border-border/60 bg-muted/40 shrink-0" style={{ width: 60, height: 60 }}>
                          <Image src={lookupAtlas()!.imagePath!} style={{ width: 60, height: 60 }} class="object-cover" />
                        </View>
                      </If>
                      <View class="flex-1 min-w-0 gap-1">
                        <View class="flex-row items-center flex-wrap gap-2">
                          <Text class="text-[16px] font-bold text-foreground">
                            {res().word}
                          </Text>
                          <If when={res().ipa !== ""}>
                            <Text class="text-[12px] font-mono text-muted-foreground">/{res().ipa}/</Text>
                          </If>
                          <If
                            when={lookupAtlas()?.found && lookupAtlas()?.id && (lookupAtlas()?.hasUs || lookupAtlas()?.hasUk)}
                            else={<PronounceButton word={res().word} />}
                          >
                            <View class="flex-row items-center gap-0.5">
                              <If when={!!lookupAtlas()?.hasUs}>
                                <PronounceButton word={res().word} atlasId={lookupAtlas()!.id} audioKind="us" label="美" />
                              </If>
                              <If when={!!lookupAtlas()?.hasUk}>
                                <PronounceButton word={res().word} atlasId={lookupAtlas()!.id} audioKind="uk" label="英" />
                              </If>
                            </View>
                          </If>
                          <If when={res().tag !== ""}>
                            <View class="rounded-md bg-muted px-1.5 py-0.5">
                              <Text class="text-[10px] text-sip-accent">
                                {res().tag}
                              </Text>
                            </View>
                          </If>
                          <If when={!!lookupAtlas()?.cefr}>
                            <View class="rounded-md bg-muted px-1.5 py-0.5">
                              <Text class="text-[10px] text-muted-foreground">
                                {lookupAtlas()!.cefr}
                                {lookupAtlas()?.topicZh ? ` · ${lookupAtlas()!.topicZh}` : ""}
                              </Text>
                            </View>
                          </If>
                        </View>
                        <If when={!!lookupAtlas()?.tip}>
                          <Text class="text-[11.5px] leading-[17px] text-muted-foreground">
                            提示：{lookupAtlas()!.tip}
                          </Text>
                        </If>
                      </View>
                    </View>
                    <View
                      onPress={() => void handleAddWord()}
                      role="button"
                      style={{ cursor: addingWord() ? "default" : "pointer", opacity: addingWord() ? 0.65 : 1 }}
                      class="flex-row items-center gap-1 rounded-lg bg-primary px-3 py-1 hover:opacity-90 active:opacity-80 shrink-0"
                    >
                      <Ico icon={Plus} size={12} class="text-primary-foreground" />
                      <Text class="text-[12px] font-medium text-primary-foreground">
                        {addingWord() ? "保存中…" : "收入生词本"}
                      </Text>
                    </View>
                  </View>
                  <View class="rounded-lg border border-border/75 bg-background px-2.5 py-1.5">
                    <Input
                      value={manualMeaning()}
                      placeholder="中文释义…"
                      onChange={(e) => manualMeaning.set(e.value)}
                      class="text-[12px] text-foreground"
                    />
                  </View>
                  <View class="rounded-lg border border-border/75 bg-background px-2.5 py-1.5">
                    <Input
                      value={manualSentence()}
                      placeholder="附带原句语境（可选）…"
                      onChange={(e) => manualSentence.set(e.value)}
                      class="text-[12px] text-foreground"
                    />
                  </View>
                </View>
              )}
            </If>
          </View>
        </View>
      </If>

      {/* Main Content: All Words (Virtualized List) vs Review Flashcard / Spelling Trainer */}
      <If when={mode() === "all"}>
        <List
          class="flex-1"
          smoothWheel
          contentClass="px-8 py-8 gap-2"
          each={allWords().length > 0 ? pagedWords() : []}
          keyExtractor={(w) => w.id}
          estimatedItemSize={78}
          header={
            <If when={allWords().length > 0}>
              <View class="w-full items-center pb-1">
                <View class="w-full flex-row flex-wrap items-center justify-between gap-2.5" style={{ maxWidth: 880 }}>
                  <View class="flex-row flex-wrap items-center gap-2">
                    <View
                      class="flex-row items-center gap-1.5 rounded-lg border border-border/60 bg-muted/45 px-2.5 py-1.5"
                      style={{ width: 240 }}
                    >
                      <Ico icon={Search} size={12.5} class="text-muted-foreground" />
                      <Input
                        value={wordFilter()}
                        placeholder="筛选单词、释义或例句…"
                        onChange={(e) => {
                          wordFilter.set(e.value);
                          wordLimit.set(WORDS_PAGE_SIZE);
                        }}
                        class="flex-1 text-[12px] text-foreground"
                      />
                      <If when={wordFilter().length > 0}>
                        <View
                          onPress={() => {
                            wordFilter.set("");
                            wordLimit.set(WORDS_PAGE_SIZE);
                          }}
                          role="button"
                          accessibilityLabel="清除筛选"
                          style={{ cursor: "pointer" }}
                          class="rounded p-0.5 hover:bg-accent active:opacity-75"
                        >
                          <Ico icon={X} size={11.5} class="text-muted-foreground" />
                        </View>
                      </If>
                    </View>
                    <View class="flex-row items-center gap-1">
                      {(
                        [
                          { id: "all" as const, label: "全部" },
                          { id: "due" as const, label: "待复习" },
                          { id: "mastered" as const, label: "已掌握" },
                          { id: "illustrated" as const, label: "有配图" },
                        ]
                      ).map((chip) => (
                        <View
                          onPress={() => {
                            statusFilter.set(chip.id);
                            wordLimit.set(WORDS_PAGE_SIZE);
                          }}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            statusFilter() === chip.id
                              ? "rounded-md bg-foreground/10 border border-border/80 px-2.5 py-1"
                              : "rounded-md border border-transparent px-2.5 py-1 hover:bg-muted/65 active:opacity-75"
                          }
                        >
                          <Text
                            class={
                              statusFilter() === chip.id
                                ? "text-[11.5px] font-medium text-foreground"
                                : "text-[11.5px] text-muted-foreground"
                            }
                          >
                            {chip.label}
                          </Text>
                        </View>
                      ))}
                    </View>
                  </View>
                  <View class="flex-row items-center gap-2 flex-wrap">
                    <View class="flex-row items-center gap-1">
                      {(
                        [
                          { id: "all" as const, label: "全部来源" },
                          { id: "web" as const, label: "网页与视频" },
                          { id: "reading" as const, label: "文章与书" },
                          { id: "media" as const, label: "播客" },
                        ]
                      ).map((chip) => (
                        <View
                          onPress={() => {
                            sourceFilter.set(chip.id);
                            wordLimit.set(WORDS_PAGE_SIZE);
                          }}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            sourceFilter() === chip.id
                              ? "rounded-md bg-sip-accent/12 border border-sip-accent/35 px-2 py-0.5"
                              : "rounded-md border border-transparent px-2 py-0.5 hover:bg-muted/65 active:opacity-75"
                          }
                        >
                          <Text
                            class={
                              sourceFilter() === chip.id
                                ? "text-[11px] font-medium text-sip-accent"
                                : "text-[11px] text-muted-foreground"
                            }
                          >
                            {chip.label}
                          </Text>
                        </View>
                      ))}
                    </View>
                    <Text class="text-[11.5px] font-mono text-muted-foreground">
                      {filteredWords().length} / {allWords().length} 词
                    </Text>
                  </View>
                </View>
              </View>
            </If>
          }
          empty={
            <View class="w-full items-center">
              <View class="w-full" style={{ maxWidth: 880 }}>
                <If
                  when={allWords().length > 0}
                  else={
                    <SipEmptyState
                      kind="vocab"
                      title={vocabLoading() ? "正在加载…" : t("vocab.emptyTitle")}
                      hint={t("vocab.emptyHint")}
                    />
                  }
                >
                  <View class="rounded-xl border border-border/75 bg-card py-10 items-center">
                    <Text class="text-[12.5px] text-muted-foreground">没有匹配的生词</Text>
                  </View>
                </If>
              </View>
            </View>
          }
          footer={
            <If when={allWords().length > 0 && remainingWords() > 0}>
              <View class="w-full items-center pt-1 pb-4">
                <View
                  onPress={() => wordLimit.update((n) => n + WORDS_PAGE_SIZE)}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="rounded-lg border border-border/75 bg-card px-4 py-1.5 hover:bg-muted/60 active:opacity-75"
                >
                  <Text class="text-[12px] text-muted-foreground">
                    显示更多（还有 {remainingWords()} 词）
                  </Text>
                </View>
              </View>
            </If>
          }
        >
          {(w) => {
            const brief = () => briefFor(w().word);
            const mastery = () => vocabMasteryLabel(w());
            return (
              <View class="w-full items-center">
                <View class="w-full" style={{ maxWidth: 880 }}>
                          <View
                            testID={`vocab-row-${w().id}`}
                            onPress={() => detailWordId.set(w().id)}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="flex-row items-center justify-between px-5 py-3.5 gap-3.5 rounded-xl border border-border/75 bg-card hover:bg-muted/35 active:opacity-90"
                          >
                            <View class="flex-1 min-w-0 gap-1">
                              <View class="flex-row items-center flex-wrap gap-2">
                                <Text class="text-[15.5px] font-semibold text-foreground">
                                  {w().word}
                                </Text>
                                <If when={w().ipa !== ""}>
                                  <Text class="text-[12px] font-mono text-muted-foreground">/{w().ipa}/</Text>
                                </If>
                                <If
                                  when={!!brief()?.id && (brief()?.hasUs || brief()?.hasUk)}
                                  else={<PronounceButton word={w().word} />}
                                >
                                  <View class="flex-row items-center gap-0.5">
                                    <If when={!!brief()?.hasUs}>
                                      <PronounceButton word={w().word} atlasId={brief()!.id} audioKind="us" label="美" />
                                    </If>
                                    <If when={!!brief()?.hasUk}>
                                      <PronounceButton word={w().word} atlasId={brief()!.id} audioKind="uk" label="英" />
                                    </If>
                                  </View>
                                </If>
                                <PronounceButton word={w().word} clip={w()} />
                                <If when={w().tag !== ""}>
                                  <View class="rounded bg-muted/70 px-1.5 py-0.5">
                                    <Text class="text-[10px] text-sip-accent">
                                      {w().tag}
                                    </Text>
                                  </View>
                                </If>
                                <If when={!!brief()?.cefr}>
                                  <View class="rounded bg-muted/70 px-1.5 py-0.5">
                                    <Text class="text-[10px] text-muted-foreground">
                                      {brief()!.cefr}
                                      {brief()?.topicZh ? ` · ${brief()!.topicZh}` : ""}
                                    </Text>
                                  </View>
                                </If>
                                <If when={mastery().tone === "mastered"}>
                                  <View class="rounded bg-emerald-500/12 px-1.5 py-0.5">
                                    <Text class="text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                                      已掌握
                                    </Text>
                                  </View>
                                </If>
                                <If when={vocabContextsOf(w()).length > 1}>
                                  <View class="rounded bg-amber-500/12 px-1.5 py-0.5">
                                    <Text class="text-[10px] font-medium text-amber-800 dark:text-amber-300">
                                      ×{vocabContextsOf(w()).length} 语境
                                    </Text>
                                  </View>
                                </If>
                                <If when={vocabContextsOf(w())[0]?.sourceKind === "web" || vocabContextsOf(w())[0]?.sourceKind === "youtube"}>
                                  <View class="rounded bg-muted px-1.5 py-0.5">
                                    <Text class="text-[10px] text-muted-foreground">
                                      {vocabSourceKindLabel(vocabContextsOf(w())[0]?.sourceKind)}
                                    </Text>
                                  </View>
                                </If>
                              </View>
                              <Text class="text-[13px] text-muted-foreground line-clamp-2">
                                {w().meaning}
                              </Text>
                              <If when={w().sentence !== ""}>
                                <Text class="text-[12px] text-muted-foreground/90 italic line-clamp-2">{w().sentence}</Text>
                              </If>
                              <If when={!!w().sentenceZh}>
                                <Text class="text-[12px] text-muted-foreground/80 line-clamp-2">{w().sentenceZh}</Text>
                              </If>
                              <If when={!!w().episodeTitle}>
                                <Text class="text-[11px] text-sip-accent line-clamp-1">{vocabSource(w())}</Text>
                              </If>
                            </View>

                            {/* Right Side: Optional 56px Thumbnail (keeps left text edge perfectly aligned) + Delete */}
                            <View class="flex-row items-center gap-2.5 shrink-0">
                              <If when={!!brief()?.thumbUrl}>
                                <View
                                  class="rounded-xl overflow-hidden border border-border/60 bg-muted/40"
                                  style={{ width: 56, height: 56 }}
                                >
                                  <Image
                                    src={brief()!.thumbUrl!}
                                    style={{ width: 56, height: 56 }}
                                    class="object-cover"
                                  />
                                </View>
                              </If>
                              <View
                                onPress={() => void handleDelete(w().id)}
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
      </If>

      <If when={mode() !== "all"}>
        <Scroll smoothWheel class="flex-1" contentClass="px-8 py-8 items-center">
          <If when={mode() === "spell"}>
            <VocabSpellingStage
              queue={spellQueue}
              focusWordId={spellFocusId}
              onRate={rateWordById}
              onClearFocus={() => spellFocusId.set(null)}
            />
          </If>

          <If when={mode() === "review"}>
          {/* Spaced Repetition Flashcard Stage */}
          <View class="w-full items-center gap-3" style={{ maxWidth: 560 }}>
            <If when={stats().total > 0 && currentCard() !== null}>
              <View class="w-full flex-row items-center justify-between px-1">
                <Text class="text-[11.5px] font-medium text-muted-foreground">
                  待复习 {stats().dueCount} 词 · 共 {stats().total} 词
                </Text>
                <View
                  onPress={() => {
                    const c = currentCard();
                    if (c) openSpellForWord(c);
                  }}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-1 rounded-md px-2 py-0.5 hover:bg-muted/70 active:opacity-75"
                >
                  <Ico icon={Keyboard} size={12} class="text-muted-foreground" />
                  <Text class="text-[11.5px] text-muted-foreground">切换拼写这个词</Text>
                </View>
              </View>
            </If>

            <If
              when={currentCard()}
              else={
                <SipEmptyState
                  kind={stats().total === 0 ? "vocab" : "flash"}
                  eyes={blink.eyes}
                  title={vocabLoading() ? "正在加载…"
                    : !vocabBook() ? "暂时无法读取生词本"
                    : stats().total === 0 ? t("vocab.emptyTitle")
                    : stats().todayReviewed > 0 ? t("vocab.doneTodayTitle") : t("vocab.noDueTodayTitle")}
                  hint={vocabLoading() || !vocabBook() ? undefined
                    : stats().total > 0 ? `已收藏 ${stats().total} 词，查词可继续添加`
                    : t("vocab.emptyHint")}
                >
                  <If when={stats().total > 0}>
                    <SipButton
                      label="拼写练习"
                      size="sm"
                      variant="primary"
                      onPress={() => mode.set("spell")}
                    />
                    <SipButton
                      label="全部生词"
                      size="sm"
                      variant="secondary"
                      onPress={() => mode.set("all")}
                    />
                  </If>
                  <SipButton
                    label="刷新"
                    size="sm"
                    variant="ghost"
                    onPress={() => void loadVocabBook()}
                  />
                </SipEmptyState>
              }
            >
              {(card) => (
                <View class="w-full rounded-2xl border border-border/75 bg-card p-7 gap-5 items-center">
                  {/* Word + Inline IPA / Pronounce Controls Row (never jumps when atlas loads) */}
                  <View class="items-center gap-2">
                    <Text class="text-[32px] font-bold tracking-tight text-foreground text-center">
                      {card().word}
                    </Text>
                    <View class="flex-row items-center justify-center flex-wrap gap-2">
                      <If when={card().ipa !== ""}>
                        <Text class="text-[13px] font-mono text-muted-foreground">
                          /{card().ipa}/
                        </Text>
                      </If>
                      <If
                        when={cardAtlas()?.found && cardAtlas()?.id && (cardAtlas()?.hasUs || cardAtlas()?.hasUk)}
                        else={<PronounceButton word={card().word} />}
                      >
                        <View class="flex-row items-center gap-1">
                          <If when={!!cardAtlas()?.hasUs}>
                            <PronounceButton word={card().word} atlasId={cardAtlas()!.id} audioKind="us" label="美音" />
                          </If>
                          <If when={!!cardAtlas()?.hasUk}>
                            <PronounceButton word={card().word} atlasId={cardAtlas()!.id} audioKind="uk" label="英音" />
                          </If>
                        </View>
                      </If>
                      <PronounceButton word={card().word} clip={card()} />
                      <If when={!!cardAtlas()?.cefr || !!cardAtlas()?.topicZh}>
                        <View class="rounded-md bg-muted/75 px-2 py-0.5">
                          <Text class="text-[10.5px] text-muted-foreground">
                            {[cardAtlas()?.cefr, cardAtlas()?.topicZh].filter(Boolean).join(" · ")}
                          </Text>
                        </View>
                      </If>
                    </View>
                  </View>

                  <If when={vocabContextsOf(card()).length > 0}>
                    <View class="w-full rounded-xl bg-muted/45 px-4 py-3 gap-1.5">
                      <Text class="text-[13px] leading-[21px] text-muted-foreground text-center">
                        {vocabContextsOf(card())[reviewCtxIdx() % vocabContextsOf(card()).length]?.sentence || card().sentence}
                      </Text>
                      <If when={vocabContextsOf(card()).length > 1}>
                        <View class="flex-row justify-center">
                          <View
                            role="button"
                            style={{ cursor: "pointer" }}
                            onPress={() => reviewCtxIdx.update((n) => (n + 1) % vocabContextsOf(card()).length)}
                            class="rounded-md bg-card/80 border border-border/60 px-2 py-0.5 hover:bg-card active:opacity-75"
                          >
                            <Text class="text-[10.5px] text-muted-foreground">
                              换一条语境（{(reviewCtxIdx() % vocabContextsOf(card()).length) + 1}/{vocabContextsOf(card()).length}）
                            </Text>
                          </View>
                        </View>
                      </If>
                    </View>
                  </If>

                  <If
                    when={revealed()}
                    else={
                      <View
                        onPress={() => revealed.set(true)}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="w-full rounded-xl bg-primary py-3 items-center hover:opacity-90 active:opacity-80"
                      >
                        <Text class="text-[14px] font-medium text-primary-foreground">
                          显示释义与语境译文
                        </Text>
                      </View>
                    }
                  >
                    <View class="w-full gap-4 items-center">
                      <View class="w-full border-t border-border/60 pt-4 items-center gap-3">
                        <If when={!!cardAtlas()?.imagePath}>
                          <View
                            class="rounded-2xl overflow-hidden border border-border/60 bg-muted/40"
                            style={{ width: 140, height: 140 }}
                          >
                            <Image
                              src={cardAtlas()!.imagePath!}
                              style={{ width: 140, height: 140 }}
                              class="object-cover"
                            />
                          </View>
                        </If>
                        <Text class="text-[16px] font-medium text-foreground text-center">
                          {card().meaning}
                        </Text>
                        <If when={Boolean(card().sentenceZh)}>
                          <Text class="text-[13px] text-muted-foreground text-center">
                            {card().sentenceZh}
                          </Text>
                        </If>
                        <If when={card().episodeTitle !== ""}>
                          <Text class="text-[11px] text-muted-foreground/80">
                            {vocabSource(card())}
                          </Text>
                        </If>
                      </View>

                      <If when={!!cardAtlas()?.tip || (cardAtlas()?.collocations?.length ?? 0) > 0 || (cardAtlas()?.examples?.length ?? 0) > 0}>
                        <View class="w-full rounded-xl bg-muted/40 px-4 py-3 gap-2">
                          <If when={(cardAtlas()?.collocations?.length ?? 0) > 0}>
                            <View class="flex-row flex-wrap gap-1.5 justify-center">
                              <Each of={(cardAtlas()?.collocations ?? []).slice(0, 4)}>
                                {(col) => (
                                  <View class="rounded-md bg-card/85 border border-border/60 px-2 py-0.5">
                                    <Text class="text-[11px] text-foreground/85">{col()}</Text>
                                  </View>
                                )}
                              </Each>
                            </View>
                          </If>
                          <If when={!!cardAtlas()?.examples?.[0]}>
                            <View class="gap-0.5">
                              <View class="flex-row items-center justify-between gap-2">
                                <Text class="flex-1 text-[12.5px] leading-[19px] text-foreground/90">
                                  {cardAtlas()!.examples![0].en}
                                </Text>
                                <If when={!!cardAtlas()?.hasEx && !!cardAtlas()?.id}>
                                  <PronounceButton word={card().word} atlasId={cardAtlas()!.id} audioKind="ex" label="例句" />
                                </If>
                              </View>
                              <Text class="text-[11.5px] leading-[17px] text-muted-foreground">
                                {cardAtlas()!.examples![0].zh}
                              </Text>
                            </View>
                          </If>
                          <If when={!!cardAtlas()?.tip}>
                            <Text class="text-[11.5px] leading-[18px] text-muted-foreground">
                              提示：{cardAtlas()!.tip}
                            </Text>
                          </If>
                        </View>
                      </If>

                      {/* 4-Level SM-2/FSRS Grading Row */}
                      <View
                        class="w-full flex-row gap-2 pt-1"
                        style={{ opacity: ratingBusy() ? 0.55 : 1 }}
                      >
                        <View
                          onPress={() => void handleRate(1)}
                          role="button"
                          activeStyle={sipPressStyle(ratingBusy(), 0.96)}
                          style={{ cursor: ratingBusy() ? "default" : "pointer", ...sipButtonTransition() }}
                          class="flex-1 rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50/75 dark:bg-rose-950/35 py-2.5 items-center hover:opacity-90"
                        >
                          <Text class="text-[12px] font-medium text-rose-700 dark:text-rose-300">
                            {t("vocab.rateAgain")}
                          </Text>
                        </View>
                        <View
                          onPress={() => void handleRate(2)}
                          role="button"
                          activeStyle={sipPressStyle(ratingBusy(), 0.96)}
                          style={{ cursor: ratingBusy() ? "default" : "pointer", ...sipButtonTransition() }}
                          class="flex-1 rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50/75 dark:bg-amber-950/35 py-2.5 items-center hover:opacity-90"
                        >
                          <Text class="text-[12px] font-medium text-amber-800 dark:text-amber-300">
                            {t("vocab.rateHard")}
                          </Text>
                        </View>
                        <View
                          onPress={() => void handleRate(3)}
                          role="button"
                          activeStyle={sipPressStyle(ratingBusy(), 0.96)}
                          style={{ cursor: ratingBusy() ? "default" : "pointer", ...sipButtonTransition() }}
                          class="flex-1 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/75 dark:bg-emerald-950/35 py-2.5 items-center hover:opacity-90"
                        >
                          <Text class="text-[12px] font-medium text-emerald-800 dark:text-emerald-300">
                            {t("vocab.rateGood")}
                          </Text>
                        </View>
                        <View
                          onPress={() => void handleRate(4)}
                          role="button"
                          activeStyle={sipPressStyle(ratingBusy(), 0.96)}
                          style={{ cursor: ratingBusy() ? "default" : "pointer", ...sipButtonTransition() }}
                          class="flex-1 rounded-xl border border-sky-200 dark:border-sky-900 bg-sky-50/75 dark:bg-sky-950/35 py-2.5 items-center hover:opacity-90"
                        >
                          <Text class="text-[12px] font-medium text-sky-800 dark:text-sky-300">
                            {t("vocab.rateEasy")}
                          </Text>
                        </View>
                      </View>
                    </View>
                  </If>
                </View>
              )}
            </If>
          </View>
        </If>
      </Scroll>
      </If>

      {/* Immersive Word Detail Study Dialog */}
      <VocabDetailDialog
        word={detailWord}
        index={detailIndex}
        total={() => filteredWords().length}
        onClose={() => detailWordId.set(null)}
        onPrev={() => {
          const idx = detailIndex();
          if (idx > 0) detailWordId.set(filteredWords()[idx - 1]?.id ?? null);
        }}
        onNext={() => {
          const idx = detailIndex();
          if (idx >= 0 && idx < filteredWords().length - 1) {
            detailWordId.set(filteredWords()[idx + 1]?.id ?? null);
          }
        }}
        onPracticeSpell={openSpellForWord}
        onDelete={(id) => void handleDelete(id)}
      />
    </View>
  );
}
