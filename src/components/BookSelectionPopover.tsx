/**
 * [INPUT]: 双语摘录沿用选文记忆色和书架线型。阅读器提供选文、目标语言和本次标签。选文存储提供快译与 AI 的偏好及划线记忆色（resolveHighlightColor）。
 * [OUTPUT]: 原地显示离线词典或译文。只将当前请求的结果用于生词和记忆色双语划线。
 * [POS]: 与书页选区对齐。显式切换时保存偏好。过期请求不更新浮卡。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { bookAppearance } from "../store/bookStore";
import { encodeHighlightColor } from "../utils/textHighlights";
import { cleanup, Clipboard, computed, effect, Scroll, signal, Text, untracked, View } from "nsh";
import { sipApi } from "../api/client";
import { notify, saveHighlight, vocabBook } from "../store/appStore";
import { bookPopoverPreference, resolveHighlightColor, wordSource, type BookPopoverMode, type Passage } from "../store/selection";
import { t } from "../utils/i18n";
import type { BookLookupResponse } from "../types";
import { BookOpen, Check, Copy, Highlighter, Ico, Languages, Plus, RefreshCw, X } from "./Icons";
import { SipSpinner } from "./SipArt";
import { englishTerm, openWordCard } from "./WordCard";

interface BookSelectionPopoverProps {
  mode: () => BookPopoverMode;
  passage: () => Passage;
  onModeChange: (next: BookPopoverMode) => void;
  onClose: () => void;
}

export function BookSelectionPopover(props: BookSelectionPopoverProps) {
  const savingVocab = signal(false);
  const savingHighlight = signal(false);
  const transEngine = () => bookPopoverPreference.get().engine;
  let disposed = false;
  cleanup(() => { disposed = true; });

  const isWordLikeSelection = computed(() => {
    const raw = props.passage().quote.quoteOrig.trim().replace(/^["'“”‘’(\[\s]+|["'“”‘’)\]\s]+$/g, "");
    if (!raw || raw.length > 40 || /[\r\n.!?;:，。！？；：]/.test(raw)) return false;
    const words = raw.split(/\s+/).filter(Boolean);
    if (words.length < 1 || words.length > 3) return false;
    return words.every((w) => /^[A-Za-z]+(?:['’-][A-Za-z]+)*$/.test(w));
  });

  const term = computed(() => {
    const raw = props.passage().quote.quoteOrig.trim();
    return englishTerm(raw) || raw.slice(0, 40);
  });

  const alreadyInVocab = computed(() => {
    const w = term().toLowerCase();
    return (vocabBook()?.words ?? []).some((item) => item.word.trim().toLowerCase() === w);
  });

  const request = computed<Parameters<typeof sipApi.bookLookup>[0]>(() => {
    const p = props.passage();
    if (props.mode() === "lookup") return { text: term(), offlineOnly: true };
    return {
      text: p.quote.quoteOrig,
      sentence: p.sentence,
      passage: p.sentence,
      bookTitle: p.quote.sourceTitle,
      target: p.target || "zh-CN",
      engine: transEngine(),
      translateOnly: true,
    };
  });
  const requestKey = computed(() => JSON.stringify([props.passage().quote.sourceUrl, request()]));
  const requests = new Map<string, Promise<BookLookupResponse>>();
  const revision = signal(0);
  const result = signal<{ key: string; revision: number; data?: BookLookupResponse; failed?: boolean } | undefined>();
  const currentResult = computed(() => {
    const item = result();
    return item?.key === requestKey() && item.revision === revision() ? item : undefined;
  });
  const loading = () => !currentResult();
  const lookupData = () => props.mode() === "lookup" ? currentResult()?.data : undefined;
  const transText = computed(() => {
    if (props.mode() !== "translate") return "";
    const data = currentResult()?.data;
    return (data?.translation?.trim() || data?.meaning?.trim() || "");
  });

  effect(() => {
    const key = requestKey();
    const attempt = revision();
    let pending = requests.get(key);
    if (!pending) {
      pending = sipApi.bookLookup(untracked(request));
      requests.set(key, pending);
    }
    let current = true;
    void pending.then(data => {
      if (current) result.set({ key, revision: attempt, data });
    }, () => {
      if (requests.get(key) === pending) requests.delete(key);
      if (current) result.set({ key, revision: attempt, failed: true });
    });
    return () => { current = false; };
  });

  function retryTranslation() {
    if (loading()) return;
    requests.delete(requestKey());
    revision.update(n => n + 1);
  }

  function changeMode(mode: BookPopoverMode) {
    bookPopoverPreference.set({ mode });
    props.onModeChange(mode);
  }

  async function handleSaveVocab() {
    if (savingVocab() || alreadyInVocab() || loading() || currentResult()?.failed) return;
    if (props.mode() === "translate" && !transText()) return;
    const p = props.passage();
    const d = lookupData();
    const meaning = d?.meaning?.trim() || d?.translation?.trim() || transText() || t("bookSelection.missingDefinition");
    const src = wordSource(p);
    savingVocab.set(true);
    try {
      const savedWord = (d?.term || d?.lemma || term()).trim();
      const nextBook = await sipApi.addVocabWord({
        word: savedWord,
        ipa: d?.phonetic || undefined,
        meaning,
        tag: d?.senses?.[0]?.pos || undefined,
        sentence: p.sentence,
        episodeId: src.episodeId,
        episodeTitle: src.episodeTitle,
        showTitle: src.showTitle,
      });
      vocabBook.set(nextBook);
      notify(t("bookSelection.wordSaved", { word: savedWord }));
    } catch (e) {
      notify(t("bookSelection.wordSaveError", { error: String(e) }), "error");
    } finally {
      savingVocab.set(false);
    }
  }

  async function handleSaveBilingualHighlight() {
    const zh = transText();
    if (savingHighlight() || !zh) return;
    const p = props.passage();
    const key = requestKey();
    savingHighlight.set(true);
    try {
      const color = await resolveHighlightColor();
      const item = await saveHighlight(
        {
          ...p.quote,
          quoteZh: zh,
          color: encodeHighlightColor(color, bookAppearance().highlightStyle ?? "marker"),
          tags: ["双语摘录"],
        },
        t("bookSelection.highlightSaved"),
      );
      if (item) {
        p.onSaved?.(item);
        if (!disposed && requestKey() === key) props.onClose();
      }
    } finally {
      savingHighlight.set(false);
    }
  }

  function handleOpenDeepWordCard() {
    const p = props.passage();
    props.onClose();
    openWordCard({ ...wordSource(p), choices: p.quote.quoteOrig }, term());
  }

  return (
    <View
      style={{ width: 348 }}
      class="rounded-2xl border border-border bg-card shadow-lg overflow-hidden"
    >
      {/* Compact Header */}
      <View class="flex-row items-center justify-between px-3.5 py-2.5 border-b border-border/70 bg-secondary/40">
        <View class="flex-row items-center gap-1.5">
          <View
            onPress={() => changeMode("lookup")}
            testID="book-popover-lookup"
            role="button"
            style={{ cursor: "pointer" }}
            class={
              props.mode() === "lookup"
                ? "flex-row items-center gap-1 rounded-md bg-card border border-border/70 px-2 py-0.5"
                : "flex-row items-center gap-1 rounded-md px-2 py-0.5 hover:bg-secondary active:opacity-75"
            }
          >
            <Ico icon={BookOpen} size={11.5} class="text-foreground" />
            <Text class={props.mode() === "lookup" ? "text-[11.5px] font-medium text-foreground" : "text-[11.5px] text-muted-foreground"}>
              {t("selection.lookup")}
            </Text>
          </View>
          <View
            onPress={() => changeMode("translate")}
            testID="book-popover-translate"
            role="button"
            style={{ cursor: "pointer" }}
            class={
              props.mode() === "translate"
                ? "flex-row items-center gap-1 rounded-md bg-card border border-border/70 px-2 py-0.5"
                : "flex-row items-center gap-1 rounded-md px-2 py-0.5 hover:bg-secondary active:opacity-75"
            }
          >
            <Ico icon={Languages} size={11.5} class="text-foreground" />
            <Text class={props.mode() === "translate" ? "text-[11.5px] font-medium text-foreground" : "text-[11.5px] text-muted-foreground"}>
              {t("selection.translate")}
            </Text>
          </View>
        </View>

        <View
          onPress={props.onClose}
          role="button"
          accessibilityLabel={t("bookSelection.close")}
          testID="book-popover-close"
          style={{ cursor: "pointer" }}
          class="rounded-md p-1 hover:bg-secondary active:opacity-75"
        >
          <Ico icon={X} size={13} class="text-muted-foreground" />
        </View>
      </View>

      {/* Body: Inline Lookup */}
      <If when={props.mode() === "lookup"}>
        <View class="p-3.5 gap-2.5">
          <View class="flex-row items-baseline justify-between gap-2">
            <View class="flex-row items-baseline gap-2 flex-1 min-w-0">
              <Text class="text-[16px] font-semibold text-foreground">{lookupData()?.term || lookupData()?.lemma || term()}</Text>
              <If when={Boolean(lookupData()?.phonetic)}>
                <Text class="text-[11.5px] font-mono text-muted-foreground">{lookupData()!.phonetic}</Text>
              </If>
            </View>
            <If when={Boolean(lookupData()?.senses?.[0]?.pos)}>
              <View class="rounded bg-secondary px-1.5 py-0.5">
                <Text class="text-[10px] text-muted-foreground">{lookupData()!.senses![0].pos}</Text>
              </View>
            </If>
          </View>

          <If
            when={!loading()}
            else={
              <View class="flex-row items-center gap-2 py-2">
                <SipSpinner size={12} />
                <Text class="text-[12px] text-muted-foreground">{t("bookSelection.lookupLoading")}</Text>
              </View>
            }
          >
            <Scroll style={{ maxHeight: 112 }}>
              <Text class="text-[12.5px] leading-[19.5px] text-foreground/90">
                {lookupData()?.meaning?.trim() || t("bookSelection.lookupMissing")}
              </Text>
            </Scroll>
          </If>

          <View class="flex-row items-center justify-between pt-2 border-t border-border/65">
            <View
              onPress={handleOpenDeepWordCard}
              role="button"
              style={{ cursor: "pointer" }}
              class="rounded-lg px-2 py-1 hover:bg-secondary active:opacity-75"
            >
              <Text class="text-[11.5px] text-muted-foreground">{t("bookSelection.deepCard")}</Text>
            </View>

            <View
              onPress={() => void handleSaveVocab()}
              role="button"
              style={{ cursor: alreadyInVocab() ? "default" : "pointer" }}
              class={
                alreadyInVocab()
                  ? "flex-row items-center gap-1 rounded-lg bg-emerald-600/12 px-2.5 py-1"
                  : "flex-row items-center gap-1 rounded-lg bg-primary px-2.5 py-1 hover:opacity-90 active:opacity-75"
              }
            >
              <If
                when={savingVocab()}
                else={
                  <Ico
                    icon={alreadyInVocab() ? Check : Plus}
                    size={12}
                    class={alreadyInVocab() ? "text-emerald-600 dark:text-emerald-400" : "text-primary-foreground"}
                  />
                }
              >
                <SipSpinner size={11} />
              </If>
              <Text
                class={
                  alreadyInVocab()
                    ? "text-[11.5px] font-medium text-emerald-600 dark:text-emerald-400"
                    : "text-[11.5px] font-medium text-primary-foreground"
                }
              >
                {alreadyInVocab() ? t("bookSelection.wordExists") : savingVocab() ? t("bookSelection.wordSaving") : t("selection.addVocab")}
              </Text>
            </View>
          </View>
        </View>
      </If>

      {/* Body: Inline Translation */}
      <If when={props.mode() === "translate"}>
        <View class="p-3.5 gap-2.5">
          <View class="flex-row items-center justify-between">
            <View class="flex-row items-center gap-1 rounded-md bg-secondary p-0.5">
              {(
                [
                  ["auto", "bookSelection.quick"],
                  ["ai", "bookSelection.context"],
                ] as const
              ).map(([id, label]) => (
                <View
                  onPress={() => bookPopoverPreference.set({ engine: id })}
                  testID={`book-popover-engine-${id}`}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class={
                    transEngine() === id
                      ? "rounded px-2 py-0.5 bg-card"
                      : "rounded px-2 py-0.5 hover:bg-muted/60 active:opacity-75"
                  }
                >
                  <Text
                    class={
                      transEngine() === id
                        ? "text-[10.5px] font-medium text-foreground"
                        : "text-[10.5px] text-muted-foreground"
                    }
                  >
                    {t(label)}
                  </Text>
                </View>
              ))}
            </View>

            <View
              onPress={retryTranslation}
              role="button"
              accessibilityLabel={t("selection.retry")}
              testID="book-popover-retry"
              style={{ cursor: "pointer" }}
              class="rounded-md p-1 hover:bg-secondary active:opacity-75"
            >
              <Ico icon={RefreshCw} size={11.5} class="text-muted-foreground" />
            </View>
          </View>

          <If
            when={!loading()}
            else={
              <View class="flex-row items-center gap-2 py-2">
                <SipSpinner size={12} />
                <Text class="text-[12px] text-muted-foreground">{t("selection.translating")}</Text>
              </View>
            }
          >
            <Scroll style={{ maxHeight: 150 }}>
              <Text class="text-[13px] leading-[21px] text-foreground">
                {transText() || t("bookSelection.translationMissing")}
              </Text>
            </Scroll>
          </If>

          <View class="flex-row items-center justify-between pt-2 border-t border-border/65">
            <View
              onPress={() => {
                if (!transText().trim()) return;
                void Clipboard.write({ text: transText().trim() }).then(() => notify(t("bookSelection.translationCopied")));
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-1 rounded-lg px-2 py-1 hover:bg-secondary active:opacity-75"
            >
              <Ico icon={Copy} size={11.5} class="text-muted-foreground" />
              <Text class="text-[11.5px] text-muted-foreground">{t("selection.copyTranslation")}</Text>
            </View>

            <If
              when={isWordLikeSelection()}
              else={
                <View
                  onPress={() => void handleSaveBilingualHighlight()}
                  testID="book-popover-save-highlight"
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-1 rounded-lg bg-primary px-2.5 py-1 hover:opacity-90 active:opacity-75"
                >
                  <If when={savingHighlight()} else={<Ico icon={Highlighter} size={11.5} class="text-primary-foreground" />}>
                    <SipSpinner size={11} />
                  </If>
                  <Text class="text-[11.5px] font-medium text-primary-foreground">
                    {savingHighlight() ? t("bookSelection.highlightSaving") : t("bookSelection.saveHighlight")}
                  </Text>
                </View>
              }
            >
              <View
                onPress={() => void handleSaveVocab()}
                testID="book-popover-save-word"
                role="button"
                style={{ cursor: alreadyInVocab() ? "default" : "pointer" }}
                class={
                  alreadyInVocab()
                    ? "flex-row items-center gap-1 rounded-lg bg-emerald-600/12 px-2.5 py-1"
                    : "flex-row items-center gap-1 rounded-lg bg-primary px-2.5 py-1 hover:opacity-90 active:opacity-75"
                }
              >
                <If
                  when={savingVocab()}
                  else={
                    <Ico
                      icon={alreadyInVocab() ? Check : Plus}
                      size={12}
                      class={alreadyInVocab() ? "text-emerald-600 dark:text-emerald-400" : "text-primary-foreground"}
                    />
                  }
                >
                  <SipSpinner size={11} />
                </If>
                <Text
                  class={
                    alreadyInVocab()
                      ? "text-[11.5px] font-medium text-emerald-600 dark:text-emerald-400"
                      : "text-[11.5px] font-medium text-primary-foreground"
                  }
                >
                  {alreadyInVocab() ? t("bookSelection.wordExists") : savingVocab() ? t("bookSelection.wordSaving") : t("selection.addVocab")}
                </Text>
              </View>
            </If>
          </View>
        </View>
      </If>
    </View>
  );
}
