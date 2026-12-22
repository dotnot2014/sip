/**
 * [INPUT]: desktopFiles 提供本机路径或文件操作文案。depends on nsh primitives (AudioPlayer, cleanup, computed, effect, Image, signal, Text, View, InputRef), Input from "nsh/base", sipApi, Icons, SipButton, SipEmptyState, WordCard (PronounceButton, fetchWordAtlasCached, vocabSource), and VocabWord / WordAtlasEntry / WordAtlasSfxName types
 * [OUTPUT]: exports VocabSpellingStage and blankTargetWord() providing unified direct-on-slot letter-by-letter spelling input (transparent native Input over slots, honest focus highlight, auto-refocus after audio/hint controls), illustrations, UK/US/example audio, blanked context sentences, hint/reveal controls, optional Word Atlas sfx cues, streak counter, and FSRS grading loop
 * [POS]: Spelling trainer stage inside VocabView's third mode ("spell"), inspired by SubCast's spelling review and enhanced with Word Atlas media
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { toFileUrl } from "../utils/desktopFiles";
import { AudioPlayer, cleanup, computed, effect, Image, signal, Text, View, type InputRef } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import type { VocabWord, WordAtlasEntry, WordAtlasSfxName } from "../types";
import { SIP_ACCENT } from "../utils/tokens";
import { CheckCircle2, Eye, Ico, RotateCcw, Volume2, VolumeX } from "./Icons";
import { SipButton } from "./SipButton";
import { SipEmptyState } from "./SipEmptyState";
import { fetchWordAtlasCached, PronounceButton, vocabSource } from "./WordCard";

const sfxPathCache = new Map<WordAtlasSfxName, Promise<string | null>>();

function getSfxPath(name: WordAtlasSfxName): Promise<string | null> {
  const cached = sfxPathCache.get(name);
  if (cached) return cached;
  const req = sipApi
    .getWordAtlasSfx(name)
    .then((res) => (res.filePath ? toFileUrl(res.filePath) : null))
    .catch(() => {
      sfxPathCache.delete(name);
      return null;
    });
  sfxPathCache.set(name, req);
  return req;
}

export function playVocabSfx(name: WordAtlasSfxName, enabled: boolean) {
  if (!enabled) return;
  void getSfxPath(name).then((uri) => {
    if (!uri) return;
    try {
      const player = new AudioPlayer(uri, { rate: 1, loop: false });
      const dispose = () => {
        try {
          player.dispose();
        } catch {}
      };
      player.on("end", dispose);
      player.on("error", dispose);
      void player.play().catch(dispose);
    } catch {}
  });
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replaces occurrences of the target word (and simple inflections) in a context sentence with a clean blank. */
export function blankTargetWord(sentence: string, word: string): string {
  const clean = word.trim();
  if (!sentence.trim() || !clean) return sentence;
  const exact = new RegExp(`\\b${escapeRegExp(clean)}(?:s|es|ed|ing|d)?\\b`, "gi");
  const replaced = sentence.replace(exact, "______");
  if (replaced !== sentence) return replaced;
  if (clean.length > 4 && /[ey]$/.test(clean)) {
    const stem = clean.slice(0, -1);
    const stemRe = new RegExp(`\\b${escapeRegExp(stem)}(?:ies|ied|ing|ed|es|s)?\\b`, "gi");
    return sentence.replace(stemRe, "______");
  }
  return sentence;
}

function normChar(ch: string): string {
  return ch.toLowerCase().replace(/[’‘]/g, "'");
}

function isAutoSeparator(ch: string): boolean {
  return ch === " " || ch === "-" || ch === "'";
}

export function VocabSpellingStage(props: {
  queue: () => VocabWord[];
  focusWordId?: () => string | null;
  onRate: (id: string, grade: 1 | 2 | 3 | 4) => Promise<void>;
  onClearFocus?: () => void;
}) {
  const sfxEnabled = signal(true);
  const cursorIndex = signal(0);
  const completedIds = signal<string[]>([]);
  const streak = signal(0);
  const typed = signal("");
  const hintsUsed = signal(0);
  const outcome = signal<"idle" | "correct" | "revealed">("idle");
  const ratingBusy = signal(false);
  const inputFocused = signal(false);
  const atlas = signal<WordAtlasEntry | null>(null);
  let inputRef: InputRef | null = null;
  let atlasTicket = 0;

  function focusSpellInput() {
    if (outcome() !== "idle") return;
    queueMicrotask(() => {
      if (outcome() !== "idle" || !inputRef) return;
      inputRef.focus();
      const end = typed().length;
      try {
        inputRef.setSelection(end, end);
      } catch {}
    });
  }

  const sessionWords = computed(() => {
    const base = props.queue();
    const focusId = props.focusWordId?.() ?? null;
    if (!focusId) return base;
    const hit = base.find((w) => w.id === focusId);
    if (!hit) return base;
    return [hit, ...base.filter((w) => w.id !== focusId)];
  });

  const remainingWords = computed(() => {
    const done = new Set(completedIds());
    return sessionWords().filter((w) => !done.has(w.id));
  });

  const currentWord = computed(() => {
    const list = remainingWords();
    if (list.length === 0) return null;
    const idx = cursorIndex() % list.length;
    return list[idx] ?? list[0] ?? null;
  });

  const totalCount = computed(() => sessionWords().length);
  const doneCount = computed(() => Math.min(completedIds().length, totalCount()));
  const progressPct = computed(() =>
    totalCount() > 0 ? Math.round((doneCount() / totalCount()) * 100) : 0
  );

  // Reset input state & hydrate Word Atlas media whenever currentWord changes
  effect(() => {
    const w = currentWord();
    const ticket = ++atlasTicket;
    typed.set("");
    hintsUsed.set(0);
    outcome.set("idle");
    atlas.set(null);
    if (!w) return;
    focusSpellInput();
    void fetchWordAtlasCached(w.word).then((meta) => {
      if (ticket === atlasTicket && meta.found) {
        atlas.set(meta);
      }
    });
  });

  // Reset session when focusWordId changes explicitly
  effect(() => {
    const focusId = props.focusWordId?.() ?? null;
    if (focusId) {
      completedIds.set([]);
      cursorIndex.set(0);
    }
  });

  cleanup(() => {
    atlasTicket++;
  });

  const targetChars = computed(() => Array.from(currentWord()?.word.trim() ?? ""));

  const contextSentence = computed(() => {
    const w = currentWord();
    if (!w) return "";
    if (w.sentence.trim()) return w.sentence.trim();
    return atlas()?.examples?.[0]?.en?.trim() ?? "";
  });

  const contextZh = computed(() => {
    const w = currentWord();
    if (!w) return "";
    if (w.sentenceZh?.trim()) return w.sentenceZh.trim();
    if (!w.sentence.trim()) return atlas()?.examples?.[0]?.zh?.trim() ?? "";
    return "";
  });

  const blankedSentence = computed(() => {
    const w = currentWord();
    const s = contextSentence();
    if (!w || !s) return "";
    return blankTargetWord(s, w.word);
  });

  const recommendedGrade = computed<1 | 2 | 3 | 4>(() => {
    if (outcome() === "revealed") return 1;
    if (hintsUsed() > 0) return 2;
    return 3;
  });

  function checkMatches(value: string, answer: string): boolean {
    const a = Array.from(answer.trim()).map(normChar).join("");
    const b = Array.from(value.trim()).map(normChar).join("");
    return a.length > 0 && a === b;
  }

  function handleTypedChange(nextVal: string) {
    if (outcome() !== "idle") return;
    const w = currentWord();
    if (!w) return;
    const answer = w.word.trim();
    const prev = typed();
    const trimmedNext = nextVal.slice(0, answer.length + 2);
    typed.set(trimmedNext);

    if (trimmedNext.length > prev.length) {
      const idx = trimmedNext.length - 1;
      const expected = answer[idx];
      if (expected && normChar(trimmedNext[idx]) === normChar(expected)) {
        playVocabSfx("key", sfxEnabled());
      } else {
        playVocabSfx("tap", sfxEnabled());
      }
    }

    if (checkMatches(trimmedNext, answer)) {
      outcome.set("correct");
      const nextStreak = streak() + 1;
      streak.set(nextStreak);
      playVocabSfx(nextStreak >= 3 ? "streak" : "correct", sfxEnabled());
    }
  }

  function handleHint() {
    if (outcome() !== "idle") return;
    const w = currentWord();
    if (!w) return;
    const answer = w.word.trim();
    const cur = typed();
    let k = 0;
    while (k < cur.length && k < answer.length && normChar(cur[k]) === normChar(answer[k])) {
      k++;
    }
    if (k >= answer.length) return;
    let nextLen = k + 1;
    while (nextLen < answer.length && isAutoSeparator(answer[nextLen])) {
      nextLen++;
    }
    const nextVal = answer.slice(0, nextLen);
    hintsUsed.update((n) => n + 1);
    typed.set(nextVal);
    playVocabSfx("key", sfxEnabled());
    if (checkMatches(nextVal, answer)) {
      outcome.set("correct");
      playVocabSfx("correct", sfxEnabled());
    } else {
      focusSpellInput();
    }
  }

  function handleSubmit() {
    if (outcome() !== "idle") return;
    const w = currentWord();
    if (!w) return;
    if (checkMatches(typed(), w.word)) {
      outcome.set("correct");
      const nextStreak = streak() + 1;
      streak.set(nextStreak);
      playVocabSfx(nextStreak >= 3 ? "streak" : "correct", sfxEnabled());
    } else {
      playVocabSfx("tap", sfxEnabled());
    }
  }

  function handleReveal() {
    if (outcome() !== "idle") return;
    const w = currentWord();
    if (!w) return;
    typed.set(w.word.trim());
    outcome.set("revealed");
    streak.set(0);
    playVocabSfx("flip", sfxEnabled());
  }

  async function handleFinishGrade(grade: 1 | 2 | 3 | 4) {
    const w = currentWord();
    if (!w || ratingBusy()) return;
    ratingBusy.set(true);
    try {
      await props.onRate(w.id, grade);
      const nextCompleted = [...completedIds(), w.id];
      completedIds.set(nextCompleted);
      if (nextCompleted.length >= totalCount()) {
        playVocabSfx("complete", sfxEnabled());
      }
      props.onClearFocus?.();
    } finally {
      ratingBusy.set(false);
    }
  }

  function handleSkip() {
    const list = remainingWords();
    if (list.length <= 1) return;
    cursorIndex.update((n) => (n + 1) % list.length);
    focusSpellInput();
  }

  function handleRestart() {
    completedIds.set([]);
    cursorIndex.set(0);
    streak.set(0);
    props.onClearFocus?.();
  }

  return (
    <View testID="vocab-spelling-stage" class="w-full items-center gap-3.5" style={{ maxWidth: 600 }}>
      {/* Top Progress & Streak Bar */}
      <If when={totalCount() > 0}>
        <View class="w-full gap-1.5 px-1">
          <View class="flex-row items-center justify-between">
            <View class="flex-row items-center gap-2.5">
              <Text class="text-[11.5px] font-medium text-muted-foreground">
                拼写进度 {doneCount()} / {totalCount()}
              </Text>
              <If when={streak() > 0}>
                <View class="flex-row items-center gap-1 rounded-md bg-emerald-500/12 px-2 py-0.5">
                  <Ico icon={CheckCircle2} size={11.5} class="text-emerald-600 dark:text-emerald-400" />
                  <Text class="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                    连对 {streak()} 词
                  </Text>
                </View>
              </If>
            </View>
            <View
              onPress={() => {
                sfxEnabled.update((v) => !v);
                focusSpellInput();
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-1 rounded-md px-2 py-0.5 hover:bg-muted/70 active:opacity-75"
            >
              <Ico
                icon={sfxEnabled() ? Volume2 : VolumeX}
                size={12.5}
                class="text-muted-foreground"
              />
              <Text class="text-[11px] text-muted-foreground">
                {sfxEnabled() ? "音效开" : "已静音"}
              </Text>
            </View>
          </View>
          <View class="w-full rounded-full bg-muted/70 overflow-hidden" style={{ height: 4 }}>
            <View
              class="rounded-full bg-primary"
              style={{ height: 4, width: `${progressPct()}%` }}
            />
          </View>
        </View>
      </If>

      <If
        when={currentWord()}
        else={
          <SipEmptyState
            kind={totalCount() === 0 ? "vocab" : "flash"}
            title={totalCount() === 0 ? "暂无可拼写生词" : "本轮拼写已完成"}
            hint={
              totalCount() === 0
                ? "阅读或听播客时查词收藏即可练习"
                : `已完成 ${totalCount()} 词拼写`
            }
          >
            <If when={totalCount() > 0}>
              <SipButton
                size="sm"
                variant="secondary"
                icon={RotateCcw}
                label="再来一轮"
                onPress={handleRestart}
              />
            </If>
          </SipEmptyState>
        }
      >
        {(w) => (
          <View class="w-full rounded-2xl border border-border/75 bg-card p-7 gap-5 items-center">
            {/* Visual Clue: Illustration + Tags */}
            <If when={!!atlas()?.imagePath}>
              <View
                class="rounded-2xl overflow-hidden border border-border/60 bg-muted/40"
                style={{ width: 144, height: 144 }}
              >
                <Image
                  src={atlas()!.imagePath!}
                  style={{ width: 144, height: 144 }}
                  class="object-cover"
                />
              </View>
            </If>

            {/* Meaning Prompt + Audio Controls */}
            <View class="items-center gap-2.5 w-full">
              <View class="flex-row items-center justify-center flex-wrap gap-1.5">
                <If when={w().tag !== ""}>
                  <View class="rounded-md bg-muted px-2 py-0.5">
                    <Text class="text-[10.5px] font-medium text-sip-accent">{w().tag}</Text>
                  </View>
                </If>
                <If when={!!atlas()?.cefr || !!atlas()?.topicZh}>
                  <View class="rounded-md bg-muted/75 px-2 py-0.5">
                    <Text class="text-[10.5px] text-muted-foreground">
                      {[atlas()?.cefr, atlas()?.topicZh].filter(Boolean).join(" · ")}
                    </Text>
                  </View>
                </If>
              </View>

              <Text class="text-[18px] leading-[26px] font-semibold text-foreground text-center">
                {w().meaning}
              </Text>

              <View class="flex-row items-center justify-center flex-wrap gap-1.5">
                <If
                  when={atlas()?.found && atlas()?.id && (atlas()?.hasUs || atlas()?.hasUk)}
                  else={<PronounceButton word={w().word} label="听发音" onAfterPress={focusSpellInput} />}
                >
                  <If when={!!atlas()?.hasUs}>
                    <PronounceButton word={w().word} atlasId={atlas()!.id} audioKind="us" label="美音" onAfterPress={focusSpellInput} />
                  </If>
                  <If when={!!atlas()?.hasUk}>
                    <PronounceButton word={w().word} atlasId={atlas()!.id} audioKind="uk" label="英音" onAfterPress={focusSpellInput} />
                  </If>
                </If>
                <If when={!!atlas()?.hasEx && !!atlas()?.id}>
                  <PronounceButton word={w().word} atlasId={atlas()!.id} audioKind="ex" label="例句" onAfterPress={focusSpellInput} />
                </If>
                <PronounceButton word={w().word} clip={w()} onAfterPress={focusSpellInput} />
              </View>
            </View>

            {/* Blanked Context Sentence */}
            <If when={blankedSentence() !== ""}>
              <View class="w-full rounded-xl bg-muted/45 px-4 py-3 gap-1">
                <Text class="text-[13.5px] leading-[21px] text-foreground/85 text-center">
                  {outcome() === "idle" ? blankedSentence() : contextSentence()}
                </Text>
                <If when={contextZh() !== ""}>
                  <Text class="text-[12px] leading-[18px] text-muted-foreground text-center">
                    {contextZh()}
                  </Text>
                </If>
              </View>
            </If>

            {/* Unified Direct-on-Slot Interactive Letter Input */}
            <View class="w-full items-center gap-3">
              <View
                testID="vocab-spell-slots"
                onPress={focusSpellInput}
                style={{
                  position: "relative",
                  cursor: outcome() === "idle" ? "text" : "default",
                }}
                class="w-full items-center rounded-xl py-2 px-2"
              >
                <View class="flex-row flex-wrap items-center justify-center gap-1.5">
                  <Each of={targetChars()}>
                    {(ch, idx) => {
                      const entered = () => typed()[idx()] ?? "";
                      const isSep = () => isAutoSeparator(ch());
                      const isMatch = () => entered() !== "" && normChar(entered()) === normChar(ch());
                      const isWrong = () => entered() !== "" && !isMatch();
                      const isActiveCursor = () =>
                        outcome() === "idle" && inputFocused() && idx() === typed().length;
                      const isIdleCursor = () =>
                        outcome() === "idle" && !inputFocused() && idx() === typed().length;

                      return (
                        <If
                          when={!isSep()}
                          else={
                            <View class="items-center justify-center px-1" style={{ height: 42 }}>
                              <Text class="text-[18px] font-mono text-muted-foreground">
                                {ch() === " " ? "·" : ch()}
                              </Text>
                            </View>
                          }
                        >
                          <View
                            class={
                              outcome() === "revealed"
                                ? "rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/75 dark:bg-amber-950/35 items-center justify-center"
                                : isMatch()
                                  ? "rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50/80 dark:bg-emerald-950/35 items-center justify-center"
                                  : isWrong()
                                    ? "rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50/80 dark:bg-rose-950/35 items-center justify-center"
                                    : isActiveCursor()
                                      ? "rounded-lg border-2 border-sip-accent bg-background items-center justify-center"
                                      : isIdleCursor()
                                        ? "rounded-lg border border-sip-accent/45 bg-background items-center justify-center"
                                        : "rounded-lg border border-border/75 bg-muted/35 items-center justify-center"
                            }
                            style={{ minWidth: 34, height: 42, paddingHorizontal: 6 }}
                          >
                            <Text
                              class={
                                outcome() === "revealed"
                                  ? "text-[18px] font-mono font-semibold text-amber-800 dark:text-amber-300"
                                  : isMatch()
                                    ? "text-[18px] font-mono font-semibold text-emerald-700 dark:text-emerald-300"
                                    : isWrong()
                                      ? "text-[18px] font-mono font-semibold text-rose-700 dark:text-rose-300"
                                      : "text-[18px] font-mono text-muted-foreground/45"
                              }
                            >
                              {entered() !== "" ? entered() : outcome() === "idle" ? "" : ch()}
                            </Text>
                          </View>
                        </If>
                      );
                    }}
                  </Each>
                </View>

                <If when={outcome() === "idle"}>
                  <Input
                    ref={(r: InputRef) => {
                      inputRef = r;
                    }}
                    testID="vocab-spell-input"
                    autoFocus
                    caret={false}
                    autoCorrect={false}
                    autoCapitalize="none"
                    submitBehavior="submit"
                    value={typed()}
                    onFocus={() => inputFocused.set(true)}
                    onBlur={() => inputFocused.set(false)}
                    onChange={(e) => handleTypedChange(e.value)}
                    onSubmit={handleSubmit}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      right: 0,
                      bottom: 0,
                      opacity: 0.01,
                      color: "transparent",
                    }}
                  />
                </If>
              </View>

              {/* Inline Focus Hint & Action Controls while Typing */}
              <If when={outcome() === "idle"}>
                <View class="w-full items-center gap-2.5" style={{ maxWidth: 360 }}>
                  <View
                    onPress={focusSpellInput}
                    style={{ cursor: inputFocused() ? "default" : "pointer" }}
                    class="px-2 py-0.5 rounded-md"
                  >
                    <Text
                      class={
                        inputFocused()
                          ? "text-[11.5px] text-muted-foreground text-center"
                          : "text-[11.5px] font-medium text-sip-accent text-center"
                      }
                    >
                      {inputFocused()
                        ? `${typed().length} / ${targetChars().length} 字母 · 直接键盘输入，回车确认`
                        : `点击上方方框开始拼写（${targetChars().length} 个字母）`}
                    </Text>
                  </View>

                  <View class="flex-row items-center justify-center flex-wrap gap-2">
                    <SipButton
                      testID="vocab-spell-hint"
                      size="xs"
                      variant="secondary"
                      label={() => (hintsUsed() > 0 ? `提示字母 (${hintsUsed()})` : "提示字母")}
                      onPress={handleHint}
                    />
                    <SipButton
                      testID="vocab-spell-reveal"
                      size="xs"
                      variant="ghost"
                      icon={Eye}
                      label="看答案"
                      onPress={handleReveal}
                    />
                    <If when={remainingWords().length > 1}>
                      <SipButton
                        size="xs"
                        variant="ghost"
                        label="换一词"
                        onPress={handleSkip}
                      />
                    </If>
                  </View>
                </View>
              </If>
            </View>

            {/* Post-Answer Feedback & FSRS Grading */}
            <If when={outcome() !== "idle"}>
              <View class="w-full gap-3.5 items-center border-t border-border/60 pt-4">
                <View class="items-center gap-1">
                  <View class="flex-row items-center gap-2">
                    <Text class="text-[22px] font-bold text-foreground">{w().word}</Text>
                    <If when={w().ipa !== ""}>
                      <Text class="text-[13px] font-mono text-muted-foreground">/{w().ipa}/</Text>
                    </If>
                  </View>
                  <Text
                    class={
                      outcome() === "correct"
                        ? "text-[12px] font-medium text-emerald-700 dark:text-emerald-300"
                        : "text-[12px] font-medium text-amber-700 dark:text-amber-300"
                    }
                  >
                    {outcome() === "correct"
                      ? hintsUsed() === 0
                        ? "拼写完全正确 · 建议选「良好」或「掌握」"
                        : `借助 ${hintsUsed()} 次提示拼出 · 建议选「困难」`
                      : "已显示答案 · 建议选「重来」加强记忆"}
                  </Text>
                </View>

                <If when={!!atlas()?.tip || (atlas()?.collocations?.length ?? 0) > 0}>
                  <View class="w-full rounded-xl bg-muted/40 px-4 py-2.5 gap-1.5">
                    <If when={(atlas()?.collocations?.length ?? 0) > 0}>
                      <View class="flex-row flex-wrap gap-1.5 justify-center">
                        <Each of={(atlas()?.collocations ?? []).slice(0, 3)}>
                          {(col) => (
                            <View class="rounded-md bg-card border border-border/60 px-2 py-0.5">
                              <Text class="text-[11px] text-foreground/85">{col()}</Text>
                            </View>
                          )}
                        </Each>
                      </View>
                    </If>
                    <If when={!!atlas()?.tip}>
                      <Text class="text-[11.5px] leading-[18px] text-muted-foreground text-center">
                        提示：{atlas()!.tip}
                      </Text>
                    </If>
                  </View>
                </If>

                <If when={!!w().episodeTitle}>
                  <Text class={SIP_ACCENT.text + " text-[11px]"}>{vocabSource(w())}</Text>
                </If>

                {/* 4-Level FSRS Rating Row with Recommended Highlight */}
                <View
                  class="w-full flex-row gap-2 pt-1"
                  style={{ opacity: ratingBusy() ? 0.55 : 1 }}
                >
                  {(
                    [
                      { grade: 1 as const, label: "重来", tone: "border-rose-200 dark:border-rose-900 bg-rose-50/75 dark:bg-rose-950/35", text: "text-rose-700 dark:text-rose-300" },
                      { grade: 2 as const, label: "困难", tone: "border-amber-200 dark:border-amber-900 bg-amber-50/75 dark:bg-amber-950/35", text: "text-amber-800 dark:text-amber-300" },
                      { grade: 3 as const, label: "良好", tone: "border-emerald-200 dark:border-emerald-900 bg-emerald-50/75 dark:bg-emerald-950/35", text: "text-emerald-800 dark:text-emerald-300" },
                      { grade: 4 as const, label: "掌握", tone: "border-sky-200 dark:border-sky-900 bg-sky-50/75 dark:bg-sky-950/35", text: "text-sky-800 dark:text-sky-300" },
                    ]
                  ).map((item) => (
                    <View
                      onPress={() => void handleFinishGrade(item.grade)}
                      role="button"
                      style={{ cursor: ratingBusy() ? "default" : "pointer" }}
                      class={`flex-1 rounded-xl border py-2.5 items-center hover:opacity-90 active:opacity-75 ${item.tone} ${
                        recommendedGrade() === item.grade ? "ring-1 ring-sip-accent" : ""
                      }`}
                    >
                      <Text class={`text-[12px] font-medium ${item.text}`}>
                        {item.label}
                        {recommendedGrade() === item.grade ? " · 推荐" : ""}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            </If>
          </View>
        )}
      </If>
    </View>
  );
}
