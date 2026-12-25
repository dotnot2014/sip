/**
 * [INPUT]: depends on nsh primitives (effect, Image, Scroll, signal, Text, View), SipDialog, SipButton, Icons, WordCard (PronounceButton, fetchWordAtlasCached, vocabSource), and VocabWord / WordAtlasEntry types
 * [OUTPUT]: exports VocabDetailDialog and vocabMasteryLabel() for inspecting any saved word with full Word Atlas illustrations, UK/US/example audio, English definitions, collocations, word family, usage tips, prev/next browsing, and one-click jump to spelling practice
 * [POS]: Immersive word study modal opened when clicking any row in VocabView's word list
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Image, openUrl, Scroll, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { notify, vocabBook } from "../store/appStore";
import { bumpKnownWordsTick } from "../utils/difficultWords";
import type { VocabWord, WordAtlasEntry, WordContext } from "../types";
import { SIP_ACCENT } from "../utils/tokens";
import { ChevronLeft, ChevronRight, ExternalLink, Ico, Keyboard, Trash2 } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { fetchWordAtlasCached, PronounceButton, vocabSource } from "./WordCard";

export const FAMILIARITY_LEVELS: ReadonlyArray<{ level: number; label: string }> = [
  { level: 1, label: "1 陌生" },
  { level: 2, label: "2 初识" },
  { level: 3, label: "3 熟悉" },
  { level: 4, label: "4 牢记" },
  { level: 5, label: "5 已掌握" },
];

export function vocabSourceKindLabel(kind?: string): string {
  switch (kind) {
    case "youtube": return "YouTube";
    case "web": return "网页";
    case "book": return "电子书";
    case "media": return "播客";
    case "article": return "文章";
    default: return "笔记";
  }
}

export function vocabMasteryScore(w: VocabWord): number {
  if ((w.familiarity ?? 0) > 0) return Math.min(5, Math.max(1, w.familiarity!));
  const reps = w.card?.reps ?? 0;
  const stability = w.card?.stability ?? 0;
  const scheduled = w.card?.scheduled_days ?? 0;
  if ((w.card?.state === 2 && scheduled >= 21) || (reps >= 2 && stability >= 14)) return 5;
  if (w.card?.state === 2 && scheduled >= 7) return 4;
  if (w.card?.state === 2) return 3;
  if (reps > 0) return 2;
  return 1;
}

export function vocabContextsOf(w: VocabWord): WordContext[] {
  if (w.contexts && w.contexts.length > 0) return w.contexts;
  if (!w.sentence?.trim()) return [];
  return [{
    sentence: w.sentence,
    sentenceZh: w.sentenceZh,
    sourceKind: w.sourceUrl?.includes("youtube.com") ? "youtube"
      : w.sourceUrl?.startsWith("http") ? "web"
      : w.showTitle?.startsWith("sip://book/") ? "book"
      : w.episodeId?.startsWith("article:") ? "article"
      : w.episodeId ? "media" : "manual",
    episodeId: w.episodeId,
    episodeTitle: w.episodeTitle,
    showTitle: w.showTitle,
    sourceUrl: w.sourceUrl,
    start: w.start,
    end: w.end,
    added: w.added,
  }];
}

export function vocabMasteryLabel(w: VocabWord): { text: string; tone: "new" | "learning" | "mastered" } {
  const score = vocabMasteryScore(w);
  if (score >= 5) return { text: "已掌握", tone: "mastered" };
  const reps = w.card?.reps ?? 0;
  if ((w.familiarity ?? 0) > 0) {
    const label = FAMILIARITY_LEVELS.find((f) => f.level === w.familiarity)?.label ?? `熟悉度 ${score}`;
    return { text: label, tone: "learning" };
  }
  if (reps > 0) return { text: `复习 ${reps} 次`, tone: "learning" };
  return { text: "新词", tone: "new" };
}

export function VocabDetailDialog(props: {
  word: () => VocabWord | null;
  index: () => number;
  total: () => number;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  onPracticeSpell: (w: VocabWord) => void;
  onDelete: (id: string) => void;
}) {
  const atlas = signal<WordAtlasEntry | null>(null);
  const loadingAtlas = signal(false);
  const famBusy = signal(false);
  let ticket = 0;

  async function updateFamiliarity(w: VocabWord, level: number) {
    if (famBusy()) return;
    famBusy.set(true);
    try {
      const res = await sipApi.setVocabFamiliarity(w.id, level);
      vocabBook.set(res.book);
      bumpKnownWordsTick();
      notify(`「${w.word}」掌握度已设为 ${level} / 5`);
    } catch (e) {
      notify(`更新失败：${String(e)}`, "error");
    } finally {
      famBusy.set(false);
    }
  }

  effect(() => {
    const current = props.word();
    const t = ++ticket;
    atlas.set(null);
    if (!current) {
      loadingAtlas.set(false);
      return;
    }
    loadingAtlas.set(true);
    void fetchWordAtlasCached(current.word)
      .then((res) => {
        if (t === ticket && res.found) atlas.set(res);
      })
      .finally(() => {
        if (t === ticket) loadingAtlas.set(false);
      });
  });

  return (
    <If when={props.word()}>
      {(w) => {
        const mastery = () => vocabMasteryLabel(w());
        const hasPrev = () => props.index() > 0;
        const hasNext = () => props.index() >= 0 && props.index() < props.total() - 1;
        const firstEnSense = () => atlas()?.senses?.[0]?.en?.trim() ?? "";

        return (
          <SipDialog
            width={540}
            testID="vocab-detail-dialog"
            backdropTestID="vocab-detail-dismiss"
            closeTestID="vocab-detail-close"
            closeLabel="关闭单词卡"
            backdropTone="light"
            onClose={props.onClose}
            title={() => w().word}
            subtitle={() => w().ipa || atlas()?.us || atlas()?.uk || ""}
            headerExtra={
              <View class="flex-row items-center gap-1">
                <If
                  when={atlas()?.found && atlas()?.id && (atlas()?.hasUs || atlas()?.hasUk)}
                  else={<PronounceButton testID="vocab-detail-speak" word={w().word} />}
                >
                  <If when={!!atlas()?.hasUs}>
                    <PronounceButton
                      testID="vocab-detail-speak"
                      word={w().word}
                      atlasId={atlas()!.id}
                      audioKind="us"
                      label="美音"
                    />
                  </If>
                  <If when={!!atlas()?.hasUk}>
                    <PronounceButton
                      word={w().word}
                      atlasId={atlas()!.id}
                      audioKind="uk"
                      label="英音"
                    />
                  </If>
                </If>
              </View>
            }
            footerLeft={
              <View class="flex-row items-center gap-1.5">
                <SipButton
                  size="sm"
                  variant="ghost"
                  icon={ChevronLeft}
                  label="上一词"
                  disabled={() => !hasPrev()}
                  onPress={props.onPrev}
                />
                <Text class="text-[11.5px] font-mono text-muted-foreground px-1">
                  {props.index() + 1} / {props.total()}
                </Text>
                <SipButton
                  size="sm"
                  variant="ghost"
                  icon={ChevronRight}
                  label="下一词"
                  disabled={() => !hasNext()}
                  onPress={props.onNext}
                />
              </View>
            }
            footerRight={
              <View class="flex-row items-center gap-2">
                <SipButton
                  size="sm"
                  variant="ghost"
                  icon={Trash2}
                  label="移除"
                  onPress={() => {
                    const id = w().id;
                    props.onDelete(id);
                    props.onClose();
                  }}
                />
                <SipButton
                  testID="vocab-detail-spell-btn"
                  size="sm"
                  variant="primary"
                  icon={Keyboard}
                  label="拼写练习"
                  onPress={() => {
                    const target = w();
                    props.onClose();
                    props.onPracticeSpell(target);
                  }}
                />
              </View>
            }
          >
            <Scroll style={{ maxHeight: 460 }}>
              <View class="gap-3.5 pr-1">
                {/* Hero Row: Illustration + Badges + Definition */}
                <View class="flex-row items-start gap-4">
                  <If when={!!atlas()?.imagePath}>
                    <View
                      class="rounded-2xl overflow-hidden border border-border/60 bg-muted/40 shrink-0"
                      style={{ width: 124, height: 124 }}
                    >
                      <Image
                        src={atlas()!.imagePath!}
                        style={{ width: 124, height: 124 }}
                        class="object-cover"
                      />
                    </View>
                  </If>

                  <View class="flex-1 min-w-0 gap-2">
                    <View class="flex-row items-center flex-wrap gap-1.5">
                      <View
                        class={
                          mastery().tone === "mastered"
                            ? "rounded-md bg-emerald-500/12 px-2 py-0.5"
                            : mastery().tone === "learning"
                              ? "rounded-md bg-amber-500/12 px-2 py-0.5"
                              : "rounded-md bg-muted px-2 py-0.5"
                        }
                      >
                        <Text
                          class={
                            mastery().tone === "mastered"
                              ? "text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300"
                              : mastery().tone === "learning"
                                ? "text-[10.5px] font-medium text-amber-800 dark:text-amber-300"
                                : "text-[10.5px] text-muted-foreground"
                          }
                        >
                          {mastery().text}
                        </Text>
                      </View>
                      <If when={w().tag !== ""}>
                        <View class="rounded-md bg-muted px-1.5 py-0.5">
                          <Text class="text-[10.5px] font-medium text-sip-accent">{w().tag}</Text>
                        </View>
                      </If>
                      <If when={!!atlas()?.cefr}>
                        <View class="rounded-md bg-muted px-1.5 py-0.5">
                          <Text class="text-[10.5px] font-medium text-foreground/80">{atlas()!.cefr}</Text>
                        </View>
                      </If>
                      <If when={!!atlas()?.topicZh}>
                        <View class="rounded-md bg-muted/70 px-1.5 py-0.5">
                          <Text class="text-[10.5px] text-muted-foreground">{atlas()!.topicZh}</Text>
                        </View>
                      </If>
                    </View>

                    <Text class="text-[15.5px] leading-[23px] font-medium text-foreground">
                      {w().meaning}
                    </Text>

                    <If when={firstEnSense() !== ""}>
                      <Text class="text-[12.5px] leading-[19px] text-muted-foreground">
                        {firstEnSense()}
                      </Text>
                    </If>

                    <If when={loadingAtlas() && !atlas()}>
                      <Text class="text-[11px] text-muted-foreground/75">正在加载配图与词光资料…</Text>
                    </If>

                    {/* 1-5 Familiarity Level Selector */}
                    <View class="flex-row items-center flex-wrap gap-1 pt-1">
                      {FAMILIARITY_LEVELS.map((lv) => {
                        const active = () => vocabMasteryScore(w()) === lv.level;
                        return (
                          <View
                            testID={`vocab-detail-fam-${lv.level}`}
                            role="button"
                            style={{ cursor: "pointer" }}
                            onPress={() => void updateFamiliarity(w(), lv.level)}
                            class={
                              active()
                                ? "rounded-md bg-sip-accent/15 border border-sip-accent/45 px-2 py-0.5"
                                : "rounded-md bg-muted/60 border border-border/50 px-2 py-0.5 hover:bg-muted active:opacity-75"
                            }
                          >
                            <Text
                              class={
                                active()
                                  ? "text-[10.5px] font-semibold text-sip-accent"
                                  : "text-[10.5px] text-muted-foreground"
                              }
                            >
                              {lv.label}
                            </Text>
                          </View>
                        );
                      })}
                    </View>

                    <If when={(w().forms?.length ?? 0) > 0}>
                      <View class="flex-row items-center flex-wrap gap-1">
                        <Text class="text-[10.5px] text-muted-foreground">已见词形：</Text>
                        <Each of={(w().forms ?? []).slice(0, 6)}>
                          {(f) => (
                            <View class="rounded bg-muted/70 px-1.5 py-0.5">
                              <Text class="text-[10px] font-mono text-foreground/80">{f()}</Text>
                            </View>
                          )}
                        </Each>
                      </View>
                    </If>
                  </View>
                </View>

                {/* Collocations, Word Family & Usage Tip */}
                <If
                  when={
                    (atlas()?.collocations?.length ?? 0) > 0 ||
                    (atlas()?.family?.length ?? 0) > 0 ||
                    !!atlas()?.tip
                  }
                >
                  <View class="rounded-xl bg-muted/45 px-4 py-3 gap-2.5">
                    <If when={(atlas()?.collocations?.length ?? 0) > 0}>
                      <View class="gap-1.5">
                        <Text class="text-[11px] font-medium text-muted-foreground">常用搭配</Text>
                        <View class="flex-row flex-wrap gap-1.5">
                          <Each of={(atlas()?.collocations ?? []).slice(0, 5)}>
                            {(col) => (
                              <View class="rounded-md bg-card border border-border/60 px-2 py-0.5">
                                <Text class="text-[11.5px] text-foreground/85">{col()}</Text>
                              </View>
                            )}
                          </Each>
                        </View>
                      </View>
                    </If>

                    <If when={(atlas()?.family?.length ?? 0) > 0}>
                      <View class="flex-row items-center flex-wrap gap-1.5">
                        <Text class="text-[11px] font-medium text-muted-foreground">词族</Text>
                        <Each of={(atlas()?.family ?? []).slice(0, 5)}>
                          {(fam) => (
                            <View class="rounded-md bg-background/80 px-2 py-0.5">
                              <Text class="text-[11px] font-mono text-foreground/80">{fam()}</Text>
                            </View>
                          )}
                        </Each>
                      </View>
                    </If>

                    <If when={!!atlas()?.tip}>
                      <View class="rounded-lg bg-card/75 px-3 py-2">
                        <Text class="text-[12px] leading-[19px] text-foreground/85">
                          辨析提示：{atlas()!.tip}
                        </Text>
                      </View>
                    </If>
                  </View>
                </If>

                {/* All Cross-Modal Encounter Contexts */}
                <If when={vocabContextsOf(w()).length > 0}>
                  <View class="rounded-xl border border-border/65 bg-card/60 px-4 py-3 gap-2.5">
                    <Text class="text-[11px] font-medium text-muted-foreground">
                      全平台语境记录（{vocabContextsOf(w()).length} 条）
                    </Text>
                    <Each of={vocabContextsOf(w())}>
                      {(ctx, idx) => (
                        <View class={idx() > 0 ? "border-t border-border/50 pt-2.5 gap-1" : "gap-1"}>
                          <View class="flex-row items-center justify-between gap-2">
                            <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                              <View class="rounded bg-muted px-1.5 py-0.5">
                                <Text class="text-[10px] font-medium text-foreground/80">
                                  {vocabSourceKindLabel(ctx().sourceKind)}
                                </Text>
                              </View>
                              <If when={Boolean(ctx().episodeTitle || ctx().showTitle)}>
                                <Text class={SIP_ACCENT.text + " text-[11px] line-clamp-1 flex-1"}>
                                  {vocabSource({
                                    episodeId: ctx().episodeId ?? "",
                                    episodeTitle: ctx().episodeTitle ?? "",
                                    showTitle: ctx().showTitle ?? undefined,
                                    start: ctx().start ?? 0,
                                    end: ctx().end ?? 0,
                                  })}
                                </Text>
                              </If>
                            </View>
                            <View class="flex-row items-center gap-1 shrink-0">
                              <If when={Boolean(ctx().episodeId && (ctx().end ?? 0) > (ctx().start ?? 0))}>
                                <PronounceButton
                                  word={w().word}
                                  clip={{
                                    episodeId: ctx().episodeId ?? "",
                                    start: ctx().start ?? 0,
                                    end: ctx().end ?? 0,
                                  }}
                                />
                              </If>
                              <If when={Boolean(ctx().sourceUrl && /^https?:\/\//i.test(ctx().sourceUrl!))}>
                                <View
                                  role="button"
                                  style={{ cursor: "pointer" }}
                                  onPress={() => void openUrl(ctx().sourceUrl!)}
                                  class="rounded p-1 hover:bg-muted active:opacity-75"
                                >
                                  <Ico icon={ExternalLink} size={11.5} class="text-muted-foreground" />
                                </View>
                              </If>
                            </View>
                          </View>
                          <Text class="text-[13.5px] leading-[21px] text-foreground/90">{ctx().sentence}</Text>
                          <If when={Boolean(ctx().sentenceZh)}>
                            <Text class="text-[12px] leading-[18px] text-muted-foreground">{ctx().sentenceZh}</Text>
                          </If>
                          <If when={Boolean(ctx().thumbnail)}>
                            <Image
                              src={ctx().thumbnail!}
                              class="mt-1.5 h-[88px] w-[156px] rounded-lg border border-border/60 object-cover"
                            />
                          </If>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>

                {/* Word Atlas Native Examples */}
                <If when={(atlas()?.examples?.length ?? 0) > 0}>
                  <View class="rounded-xl bg-muted/35 px-4 py-3 gap-2.5">
                    <Text class="text-[11px] font-medium text-muted-foreground">语境例句</Text>
                    <If when={!!atlas()?.examples?.[0]}>
                      <View class="gap-0.5">
                        <View class="flex-row items-start justify-between gap-2">
                          <Text class="flex-1 text-[13px] leading-[20px] text-foreground/90">
                            {atlas()!.examples![0].en}
                          </Text>
                          <If when={!!atlas()?.hasEx && !!atlas()?.id}>
                            <PronounceButton
                              word={w().word}
                              atlasId={atlas()!.id}
                              audioKind="ex"
                              label="朗读"
                            />
                          </If>
                        </View>
                        <Text class="text-[12px] leading-[18px] text-muted-foreground">
                          {atlas()!.examples![0].zh}
                        </Text>
                      </View>
                    </If>
                    <If when={!!atlas()?.examples?.[1]}>
                      <View class="border-t border-border/50 pt-2 gap-0.5">
                        <View class="flex-row items-start justify-between gap-2">
                          <Text class="flex-1 text-[13px] leading-[20px] text-foreground/90">
                            {atlas()!.examples![1].en}
                          </Text>
                          <If when={!!atlas()?.hasEx2 && !!atlas()?.id}>
                            <PronounceButton
                              word={w().word}
                              atlasId={atlas()!.id}
                              audioKind="ex2"
                              label="进阶"
                            />
                          </If>
                        </View>
                        <Text class="text-[12px] leading-[18px] text-muted-foreground">
                          {atlas()!.examples![1].zh}
                        </Text>
                      </View>
                    </If>
                  </View>
                </If>
              </View>
            </Scroll>
          </SipDialog>
        );
      }}
    </If>
  );
}
