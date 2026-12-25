/**
 * [INPUT]: depends on nsh primitives (Clipboard, computed, openUrl, signal, Text, View), Input from "nsh/base", sipApi from "../api/client", sipUiState (getSipUiCardState, recordSipUiBinding, updateSipUiCardState), sipUi parser/projections, tokens (SIP_ACCENT), fonts (resolveFontFamily), i18n (t), SipButton, SipTooltip, SipSpinner, Icons
 * [OUTPUT]: exports SipUiCard rendering the 5 native Sip Learning UI primitives (digest, compare, sequence, recall, lexicon) with responsive width switching (<460pt compact mode), offline in-place "考考我" quiz overlay, Socratic progressive hints, AnchorBus anti-hallucination pills, in-place v1/v2 evolution, and FSRS/note write-back
 * [POS]: Zero-WebView native presentation layer invoked by AiArtifactCard for ```sip-ui blocks across Assistant, Article, Book, and Media AI chat surfaces
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, computed, effect, openUrl, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { activeChatModel, activeChatProviderId, notify } from "../store/appStore";
import {
  commitSipUiPreviewState,
  getSipUiCardState,
  recordSipUiBinding,
  updateSipUiCardState,
  type SipUiCardMeta,
  type SipUiSurface,
} from "../store/sipUiState";
import {
  parseSipUiBlock,
  sipUiToMarkdown,
  type SipUiAnchor,
  type SipUiAnchorValidator,
  type SipUiCard as SipUiCardData,
  type SipUiCompareData,
  type SipUiDigestItem,
  type SipUiKind,
  type SipUiLexiconItem,
  type SipUiRecallData,
  type SipUiRecallItem,
  type SipUiSequenceData,
  type SipUiUserState,
} from "../utils/sipUi";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import {
  BookMarked,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Columns2,
  Copy,
  Eye,
  Feather,
  GitBranch,
  GraduationCap,
  Ico,
  Link2,
  MessageSquare,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
} from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";

export interface SipUiCardScope {
  surface: SipUiSurface;
  scopeId: string;
  messageId: string;
  sourceTitle?: string;
  sourceAuthor?: string;
  sourceUrl?: string;
  preview?: boolean;
  anchorValidator?: SipUiAnchorValidator;
}

export interface SipUiCardProps {
  card: () => SipUiCardData;
  cardIndex: number;
  scope?: SipUiCardScope;
  fontFamily?: string;
  onSeekSeconds?: (seconds: number) => void;
  onOpenSourceIndex?: (sourceIndex: number) => void;
  onLinkPress?: (event: { url: string }) => void;
  onDiscussItem?: (prompt: string, sourceQuote?: string) => void;
}

function kindMeta(kind: SipUiKind): { label: string; icon: string } {
  switch (kind) {
    case "digest":
      return { label: t("sipUi.kindDigest"), icon: BookOpen };
    case "compare":
      return { label: t("sipUi.kindCompare"), icon: Columns2 };
    case "sequence":
      return { label: t("sipUi.kindSequence"), icon: GitBranch };
    case "recall":
      return { label: t("sipUi.kindRecall"), icon: GraduationCap };
    case "lexicon":
      return { label: t("sipUi.kindLexicon"), icon: BookMarked };
  }
}

const BADGE_COLORS = [
  "#D4631E",
  "#2D7A56",
  "#2E67A0",
  "#B07518",
  "#7E4B8E",
  "#237882",
] as const;

function AnchorPills(props: {
  anchors: SipUiAnchor[];
  onSeekSeconds?: (seconds: number) => void;
  onOpenSourceIndex?: (sourceIndex: number) => void;
  onLinkPress?: (event: { url: string }) => void;
}) {
  if (!props.anchors || props.anchors.length === 0) return null;
  return (
    <View class="flex-row flex-wrap items-center gap-1 pt-0.5">
      {props.anchors.map((a) => {
        const clickable =
          a.verified &&
          ((a.kind === "timestamp" && typeof a.seconds === "number" && Boolean(props.onSeekSeconds)) ||
            (a.kind === "book_source" && typeof a.sourceIndex === "number" && Boolean(props.onOpenSourceIndex)) ||
            (a.kind === "sip_link" && Boolean(a.url) && Boolean(props.onLinkPress)) ||
            (a.kind === "url" && Boolean(a.url)));

        if (!clickable) {
          return (
            <View
              testID={`sip-ui-anchor-plain-${a.label}`}
              class="h-5 px-1.5 rounded-md bg-muted/60 items-center justify-center"
            >
              <Text class="text-[10.5px] font-mono text-muted-foreground">{a.label}</Text>
            </View>
          );
        }

        const icon =
          a.kind === "timestamp" ? Play : a.kind === "book_source" ? BookOpen : Link2;
        return (
          <View
            testID={`sip-ui-anchor-${a.kind}-${a.label}`}
            role="button"
            style={{ cursor: "pointer", height: 22 }}
            class="px-1.5 rounded-md border border-border/80 bg-card flex-row items-center gap-1 hover:bg-accent active:opacity-75"
            onPress={() => {
              if (a.kind === "timestamp" && typeof a.seconds === "number") {
                props.onSeekSeconds?.(a.seconds);
              } else if (a.kind === "book_source" && typeof a.sourceIndex === "number") {
                props.onOpenSourceIndex?.(a.sourceIndex);
              } else if (a.kind === "sip_link" && a.url) {
                props.onLinkPress?.({ url: a.url });
              } else if (a.kind === "url" && a.url) {
                void openUrl(a.url);
              }
            }}
          >
            <Ico icon={icon} size={9.5} class="text-sip-accent" />
            <Text class="text-[10.5px] font-mono text-foreground/90">{a.label}</Text>
          </View>
        );
      })}
    </View>
  );
}

function DigestBody(props: {
  items: SipUiDigestItem[];
  state: () => SipUiUserState;
  meta: () => SipUiCardMeta;
  compact: () => boolean;
  onSeekSeconds?: (seconds: number) => void;
  onOpenSourceIndex?: (sourceIndex: number) => void;
  onLinkPress?: (event: { url: string }) => void;
  onDiscussItem?: (prompt: string, sourceQuote?: string) => void;
  onSaveItem: (itemId: string, quote: string, note: string) => Promise<void>;
}) {
  const savingId = signal<string | null>(null);
  return (
    <View class="p-3 gap-2">
      <Each of={props.items} key="index">
        {(item, idx) => {
          const masked = () =>
            Boolean(props.state().quizOverlay) && !props.state().quizRevealed?.[item().id];
          const saved = () => Boolean(props.state().savedNotes?.[item().id]);
          const revealOne = () => {
            updateSipUiCardState(props.meta(), (prev) => ({
              ...prev,
              quizRevealed: { ...(prev.quizRevealed ?? {}), [item().id]: true },
            }));
          };
          return (
            <View
              testID={`sip-ui-digest-item-${idx()}`}
              class="rounded-xl border border-border/65 bg-card/85 px-3 py-2.5 gap-1.5"
            >
              <View class="flex-row items-start gap-2">
                <View
                  class="w-5 h-5 rounded-md items-center justify-center shrink-0 mt-0.5"
                  style={{ backgroundColor: "rgba(212, 99, 30, 0.12)" }}
                >
                  <Text
                    class="text-[10.5px] font-semibold tabular-nums"
                    style={{ color: SIP_ACCENT.mark }}
                  >
                    {idx() + 1}
                  </Text>
                </View>
                <View class="flex-1 min-w-0 gap-1">
                  <Text class="text-[13px] font-semibold leading-[20px] text-foreground">
                    {item().claim}
                  </Text>
                  <If when={Boolean(item().evidence)}>
                    <If
                      when={!masked()}
                      else={
                        <View
                          role="button"
                          style={{ cursor: "pointer" }}
                          onPress={revealOne}
                          class="rounded-lg bg-secondary/70 px-2.5 py-1.5 flex-row items-center gap-1.5 hover:bg-accent active:opacity-75"
                        >
                          <Ico icon={Eye} size={11.5} class="text-muted-foreground" />
                          <Text class="text-[11.5px] text-muted-foreground">
                            {t("sipUi.tapToRevealEvidence")}
                          </Text>
                        </View>
                      }
                    >
                      <Text class="text-[12.5px] leading-[19px] text-foreground/85">
                        {item().evidence}
                      </Text>
                    </If>
                  </If>
                  <If when={Boolean(item().caveat) && !masked()}>
                    <View class="rounded-lg bg-secondary/50 px-2.5 py-1.5">
                      <Text class="text-[11.5px] leading-[17px] text-muted-foreground">
                        {`${t("sipUi.caveatPrefix")}${item().caveat}`}
                      </Text>
                    </View>
                  </If>
                  <AnchorPills
                    anchors={item().anchors}
                    onSeekSeconds={props.onSeekSeconds}
                    onOpenSourceIndex={props.onOpenSourceIndex}
                    onLinkPress={props.onLinkPress}
                  />
                </View>
                <View class="flex-row items-center gap-0.5 shrink-0" style={{ minWidth: 52, justifyContent: "flex-end" }}>
                  <View
                    role="button"
                    style={{ cursor: "pointer", width: 24, height: 24 }}
                    class="rounded-md items-center justify-center hover:bg-accent active:opacity-75"
                    onPress={() => {
                      if (saved() || savingId() === item().id) return;
                      savingId.set(item().id);
                      void props
                        .onSaveItem(
                          item().id,
                          item().claim,
                          [item().evidence, item().caveat ? `边界：${item().caveat}` : ""]
                            .filter(Boolean)
                            .join("\n")
                        )
                        .finally(() => {
                          if (savingId() === item().id) savingId.set(null);
                        });
                    }}
                  >
                    <SipTooltip label={() => (saved() ? t("sipUi.savedNote") : t("sipUi.saveNote"))} />
                    <If when={savingId() === item().id} else={<Ico icon={saved() ? Check : Feather} size={11.5} class={saved() ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"} />}>
                      <SipSpinner size={11} />
                    </If>
                  </View>
                  <If when={Boolean(props.onDiscussItem)}>
                    <View
                      role="button"
                      style={{ cursor: "pointer", width: 24, height: 24 }}
                      class="rounded-md items-center justify-center hover:bg-accent active:opacity-75"
                      onPress={() =>
                        props.onDiscussItem?.(
                          t("sipUi.discussDigestPrompt", { claim: item().claim }),
                          item().evidence || item().claim
                        )
                      }
                    >
                      <SipTooltip label={() => t("sipUi.discussItem")} />
                      <Ico icon={MessageSquare} size={11.5} class="text-muted-foreground" />
                    </View>
                  </If>
                </View>
              </View>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

function CompareBody(props: {
  data: SipUiCompareData;
  state: () => SipUiUserState;
  meta: () => SipUiCardMeta;
  compact: () => boolean;
  onSeekSeconds?: (seconds: number) => void;
  onOpenSourceIndex?: (sourceIndex: number) => void;
  onLinkPress?: (event: { url: string }) => void;
  onDiscussItem?: (prompt: string, sourceQuote?: string) => void;
}) {
  const revealCell = (key: string) => {
    updateSipUiCardState(props.meta(), (prev) => ({
      ...prev,
      quizRevealed: { ...(prev.quizRevealed ?? {}), [key]: true },
    }));
  };

  return (
    <If
      when={!props.compact()}
      else={
        /* Narrow inspector (<460pt): stacked dimension cards */
        <View testID="sip-ui-compare-compact" class="p-3 gap-2">
          <Each of={props.data.rows} key="index">
            {(row, rIdx) => (
              <View class="rounded-xl border border-border/65 bg-card/85 px-3 py-2.5 gap-2">
                <Text class="text-[12.5px] font-semibold text-foreground">
                  {row().aspect}
                </Text>
                <View class="gap-1.5">
                  <Each of={props.data.columns} key="index">
                    {(col, cIdx) => {
                      const maskKey = `${row().id}:${cIdx()}`;
                      const masked = () =>
                        Boolean(props.state().quizOverlay) &&
                        cIdx() > 0 &&
                        !props.state().quizRevealed?.[maskKey];
                      return (
                        <View class="rounded-lg bg-secondary/45 px-2.5 py-2 gap-1">
                          <Text class="text-[10.5px] font-medium text-muted-foreground">
                            {col()}
                          </Text>
                          <If
                            when={!masked()}
                            else={
                              <View
                                role="button"
                                style={{ cursor: "pointer" }}
                                onPress={() => revealCell(maskKey)}
                                class="flex-row items-center gap-1 active:opacity-75"
                              >
                                <Ico icon={Eye} size={11} class="text-muted-foreground" />
                                <Text class="text-[11.5px] text-muted-foreground">
                                  {t("sipUi.tapToReveal")}
                                </Text>
                              </View>
                            }
                          >
                            <Text class="text-[12px] leading-[18px] text-foreground/90">
                              {row().cells[cIdx()] || "—"}
                            </Text>
                            <AnchorPills
                              anchors={row().cellAnchors[cIdx()] ?? []}
                              onSeekSeconds={props.onSeekSeconds}
                              onOpenSourceIndex={props.onOpenSourceIndex}
                              onLinkPress={props.onLinkPress}
                            />
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                </View>
                <If when={Boolean(row().note)}>
                  <Text class="text-[11px] leading-[16px] text-muted-foreground pt-0.5">
                    {row().note}
                  </Text>
                </If>
              </View>
            )}
          </Each>
        </View>
      }
    >
      {/* Wide view (>=460pt): editorial horizontal-rule matrix table */}
      <View testID="sip-ui-compare-table" class="p-3 gap-0">
        <View class="flex-row items-center gap-3 px-2.5 pb-2 border-b border-border">
          <View style={{ width: 112, flexShrink: 0 }}>
            <Text class="text-[11px] font-semibold text-muted-foreground">
              {t("sipUi.dimensionHeader")}
            </Text>
          </View>
          <Each of={props.data.columns} key="index">
            {(col, cIdx) => (
              <View class="flex-1 min-w-0 gap-0.5">
                <Text class="text-[11.5px] font-semibold text-foreground">{col()}</Text>
                <AnchorPills
                  anchors={props.data.columnAnchors[cIdx()] ?? []}
                  onSeekSeconds={props.onSeekSeconds}
                  onOpenSourceIndex={props.onOpenSourceIndex}
                  onLinkPress={props.onLinkPress}
                />
              </View>
            )}
          </Each>
        </View>
        <Each of={props.data.rows} key="index">
          {(row, rIdx) => (
            <View
              class={`px-2.5 py-2.5 gap-1.5 ${rIdx() > 0 ? "border-t border-border/55" : ""}`}
            >
              <View class="flex-row items-start gap-3">
                <View style={{ width: 112, flexShrink: 0 }} class="gap-1">
                  <Text class="text-[12px] font-semibold leading-[18px] text-foreground">
                    {row().aspect}
                  </Text>
                  <If when={Boolean(props.onDiscussItem)}>
                    <View
                      role="button"
                      style={{ cursor: "pointer" }}
                      onPress={() =>
                        props.onDiscussItem?.(
                          t("sipUi.discussComparePrompt", { aspect: row().aspect }),
                          row().cells.filter(Boolean).join(" / ")
                        )
                      }
                      class="flex-row items-center gap-1 hover:opacity-80 active:opacity-65"
                    >
                      <Ico icon={MessageSquare} size={10} class="text-muted-foreground" />
                      <Text class="text-[10.5px] text-muted-foreground">
                        {t("sipUi.deepen")}
                      </Text>
                    </View>
                  </If>
                </View>
                <Each of={props.data.columns} key="index">
                  {(_, cIdx) => {
                    const maskKey = `${row().id}:${cIdx()}`;
                    const masked = () =>
                      Boolean(props.state().quizOverlay) &&
                      cIdx() > 0 &&
                      !props.state().quizRevealed?.[maskKey];
                    return (
                      <View class="flex-1 min-w-0 gap-1">
                        <If
                          when={!masked()}
                          else={
                            <View
                              role="button"
                              style={{ cursor: "pointer" }}
                              onPress={() => revealCell(maskKey)}
                              class="rounded-md bg-secondary/70 px-2 py-1 flex-row items-center gap-1 hover:bg-accent active:opacity-75"
                            >
                              <Ico icon={Eye} size={11} class="text-muted-foreground" />
                              <Text class="text-[11px] text-muted-foreground">
                                {t("sipUi.tapToReveal")}
                              </Text>
                            </View>
                          }
                        >
                          <Text class="text-[12px] leading-[19px] text-foreground/90">
                            {row().cells[cIdx()] || "—"}
                          </Text>
                          <AnchorPills
                            anchors={row().cellAnchors[cIdx()] ?? []}
                            onSeekSeconds={props.onSeekSeconds}
                            onOpenSourceIndex={props.onOpenSourceIndex}
                            onLinkPress={props.onLinkPress}
                          />
                        </If>
                      </View>
                    );
                  }}
                </Each>
              </View>
              <If when={Boolean(row().note)}>
                <View style={{ paddingLeft: 124 }}>
                  <Text class="text-[11px] leading-[17px] text-muted-foreground">
                    {row().note}
                  </Text>
                </View>
              </If>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
}

function SequenceBody(props: {
  data: SipUiSequenceData;
  state: () => SipUiUserState;
  meta: () => SipUiCardMeta;
  onSeekSeconds?: (seconds: number) => void;
  onOpenSourceIndex?: (sourceIndex: number) => void;
  onLinkPress?: (event: { url: string }) => void;
}) {
  const toggleCheck = (id: string) => {
    updateSipUiCardState(props.meta(), (prev) => ({
      ...prev,
      checked: { ...(prev.checked ?? {}), [id]: !prev.checked?.[id] },
    }));
  };
  const revealOne = (id: string) => {
    updateSipUiCardState(props.meta(), (prev) => ({
      ...prev,
      quizRevealed: { ...(prev.quizRevealed ?? {}), [id]: true },
    }));
  };

  return (
    <View class="p-3 gap-2">
      <Each of={props.data.items} key="index">
        {(item, idx) => {
          const checked = () => Boolean(props.state().checked?.[item().id]);
          const masked = () =>
            Boolean(props.state().quizOverlay) && !props.state().quizRevealed?.[item().id];
          const color = () => BADGE_COLORS[idx() % BADGE_COLORS.length]!;
          const canSeek = () =>
            typeof item().timeSec === "number" && Boolean(props.onSeekSeconds);
          return (
            <View class="rounded-xl border border-border/60 bg-card/85 px-3 py-2 flex-row items-start gap-2.5">
              <If when={props.data.checkable}>
                <View
                  testID={`sip-ui-seq-check-${idx()}`}
                  role="button"
                  style={{ cursor: "pointer", width: 20, height: 20, marginTop: 1 }}
                  class="items-center justify-center shrink-0 active:opacity-75"
                  onPress={() => toggleCheck(item().id)}
                >
                  <Ico
                    icon={checked() ? CheckCircle2 : Circle}
                    size={16}
                    class={checked() ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"}
                  />
                </View>
              </If>
              <View
                testID={`sip-ui-seq-badge-${idx()}`}
                role={canSeek() ? "button" : undefined}
                style={{
                  cursor: canSeek() ? "pointer" : "default",
                  backgroundColor: "rgba(212, 99, 30, 0.10)",
                  flexShrink: 0,
                  minWidth: 34,
                }}
                class="h-6 px-2 rounded-md items-center justify-center flex-row gap-1 hover:opacity-85 active:opacity-75"
                onPress={() => {
                  if (canSeek()) props.onSeekSeconds?.(item().timeSec!);
                }}
              >
                <If when={canSeek()}>
                  <Ico icon={Play} size={8.5} class="text-sip-accent" />
                </If>
                <Text
                  class="text-[10.5px] font-mono font-semibold"
                  style={{ color: canSeek() ? SIP_ACCENT.mark : color() }}
                >
                  {item().badge}
                </Text>
              </View>
              <View class="flex-1 min-w-0 gap-1">
                <Text
                  class={`text-[12.5px] font-semibold leading-[19px] ${checked() ? "text-muted-foreground line-through" : "text-foreground"}`}
                >
                  {item().head}
                </Text>
                <If when={Boolean(item().detail)}>
                  <If
                    when={!masked()}
                    else={
                      <View
                        role="button"
                        style={{ cursor: "pointer" }}
                        onPress={() => revealOne(item().id)}
                        class="rounded-md bg-secondary/70 px-2 py-1 flex-row items-center gap-1 hover:bg-accent active:opacity-75"
                      >
                        <Ico icon={Eye} size={11} class="text-muted-foreground" />
                        <Text class="text-[11px] text-muted-foreground">
                          {t("sipUi.tapToReveal")}
                        </Text>
                      </View>
                    }
                  >
                    <Text class="text-[12px] leading-[18px] text-foreground/85">
                      {item().detail}
                    </Text>
                  </If>
                </If>
                <AnchorPills
                  anchors={item().anchors}
                  onSeekSeconds={props.onSeekSeconds}
                  onOpenSourceIndex={props.onOpenSourceIndex}
                  onLinkPress={props.onLinkPress}
                />
              </View>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

function RecallBody(props: {
  data: SipUiRecallData;
  state: () => SipUiUserState;
  meta: () => SipUiCardMeta;
  onSeekSeconds?: (seconds: number) => void;
  onOpenSourceIndex?: (sourceIndex: number) => void;
  onLinkPress?: (event: { url: string }) => void;
  onDiscussItem?: (prompt: string, sourceQuote?: string) => void;
}) {
  const activeIdx = signal(0);
  const items = () => props.data.items;
  const total = () => items().length;
  const current = (): SipUiRecallItem | undefined =>
    items()[Math.min(Math.max(0, activeIdx()), Math.max(0, total() - 1))];

  const attempt = () => {
    const it = current();
    return it ? props.state().recall?.[it.id] ?? {} : {};
  };

  const patchAttempt = (id: string, patch: Record<string, unknown>) => {
    updateSipUiCardState(props.meta(), (prev) => ({
      ...prev,
      recall: {
        ...(prev.recall ?? {}),
        [id]: { ...(prev.recall?.[id] ?? {}), ...patch },
      },
    }));
  };

  const hintCount = () => Math.max(0, attempt().hintsUsed ?? 0);
  const availableHints = () => current()?.hints ?? [];

  return (
    <If when={Boolean(current())}>
      <View class="p-3 gap-2.5">
        {/* Progress & stepper */}
        <If when={total() > 1}>
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[11px] text-muted-foreground tabular-nums">
              {`${Math.min(activeIdx() + 1, total())} / ${total()}`}
            </Text>
            <View class="flex-row items-center gap-1">
              <View
                role="button"
                style={{ cursor: activeIdx() > 0 ? "pointer" : "default", width: 24, height: 24 }}
                class={`rounded-md border border-border items-center justify-center ${activeIdx() > 0 ? "bg-card hover:bg-accent active:opacity-75" : "opacity-40"}`}
                onPress={() => {
                  if (activeIdx() > 0) activeIdx.set(activeIdx() - 1);
                }}
              >
                <Ico icon={ChevronLeft} size={12} class="text-foreground" />
              </View>
              <View
                role="button"
                style={{ cursor: activeIdx() < total() - 1 ? "pointer" : "default", width: 24, height: 24 }}
                class={`rounded-md border border-border items-center justify-center ${activeIdx() < total() - 1 ? "bg-card hover:bg-accent active:opacity-75" : "opacity-40"}`}
                onPress={() => {
                  if (activeIdx() < total() - 1) activeIdx.set(activeIdx() + 1);
                }}
              >
                <Ico icon={ChevronRight} size={12} class="text-foreground" />
              </View>
            </View>
          </View>
        </If>

        {/* Question card */}
        <View class="rounded-xl border border-border/65 bg-card px-3.5 py-3 gap-2.5">
          <Text class="text-[13.5px] font-semibold leading-[21px] text-foreground">
            {current()!.q}
          </Text>

          {/* Choice mode */}
          <If when={current()!.options.length >= 2}>
            <View class="gap-1.5">
              <Each of={current()!.options} key="index">
                {(opt, oi) => {
                  const chosen = () => attempt().selectedIndex === oi();
                  const revealed = () => Boolean(attempt().revealed);
                  const isCorrectOpt = () => current()!.answerIndex === oi();
                  const boxClass = () => {
                    if (revealed() && isCorrectOpt()) {
                      return "border-emerald-500/70 bg-emerald-500/10";
                    }
                    if (revealed() && chosen() && !isCorrectOpt()) {
                      return "border-red-500/60 bg-red-500/10";
                    }
                    if (chosen()) {
                      return "border-sip-accent bg-sip-dot/10";
                    }
                    return "border-border/80 bg-secondary/35 hover:bg-accent";
                  };
                  return (
                    <View
                      testID={`sip-ui-recall-opt-${oi()}`}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={`rounded-lg border px-3 py-2 flex-row items-center gap-2 active:opacity-80 ${boxClass()}`}
                      onPress={() => {
                        const it = current()!;
                        const ok = it.answerIndex === undefined ? undefined : oi() === it.answerIndex;
                        patchAttempt(it.id, {
                          selectedIndex: oi(),
                          revealed: true,
                          correct: ok,
                        });
                      }}
                    >
                      <Text class="text-[11px] font-mono font-semibold text-muted-foreground w-4 shrink-0">
                        {String.fromCharCode(65 + oi())}.
                      </Text>
                      <Text class="text-[12.5px] leading-[18px] text-foreground flex-1">
                        {opt()}
                      </Text>
                      <If when={revealed() && isCorrectOpt()}>
                        <Ico icon={Check} size={13} class="text-emerald-600 dark:text-emerald-400 shrink-0" />
                      </If>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>

          {/* Cloze mode */}
          <If when={props.data.mode === "cloze" && current()!.options.length < 2}>
            <View class="flex-row items-center gap-2">
              <Input
                value={attempt().typedAnswer ?? ""}
                placeholder={t("sipUi.clozePlaceholder")}
                class="flex-1 h-9 px-3 rounded-lg bg-background border border-border text-[12.5px] text-foreground"
                onChange={(e) => patchAttempt(current()!.id, { typedAnswer: e.value.slice(0, 200) })}
                onSubmit={() => {
                  const it = current()!;
                  const guess = (attempt().typedAnswer ?? "").trim().toLowerCase();
                  const target = it.answerText.trim().toLowerCase();
                  patchAttempt(it.id, {
                    revealed: true,
                    correct: Boolean(guess && target && target.includes(guess)),
                  });
                }}
              />
              <SipButton
                size="sm"
                variant="primary"
                label={() => t("sipUi.checkAnswer")}
                onPress={() => {
                  const it = current()!;
                  const guess = (attempt().typedAnswer ?? "").trim().toLowerCase();
                  const target = it.answerText.trim().toLowerCase();
                  patchAttempt(it.id, {
                    revealed: true,
                    correct: Boolean(guess && target && target.includes(guess)),
                  });
                }}
              />
            </View>
          </If>

          {/* Flip mode */}
          <If when={props.data.mode !== "cloze" && current()!.options.length < 2 && !attempt().revealed}>
            <SipButton
              testID="sip-ui-recall-flip"
              size="sm"
              variant="secondary"
              label={() => t("sipUi.showAnswer")}
              onPress={() => patchAttempt(current()!.id, { revealed: true, flipped: true })}
            />
          </If>

          {/* Socratic progressive hints */}
          <If when={!attempt().revealed && availableHints().length > 0}>
            <View class="gap-1.5">
              <If when={hintCount() > 0}>
                <Each of={availableHints().slice(0, hintCount())} key="index">
                  {(h, hi) => (
                    <View class="rounded-lg bg-secondary/50 px-2.5 py-1.5">
                      <Text class="text-[11.5px] leading-[17px] text-foreground/85">
                        {`${t("sipUi.hintLabel", { n: hi() + 1 })}${h()}`}
                      </Text>
                    </View>
                  )}
                </Each>
              </If>
              <If when={hintCount() < availableHints().length}>
                <View class="items-start">
                  <SipButton
                    testID="sip-ui-recall-hint"
                    size="xs"
                    variant="ghost"
                    label={() => t("sipUi.nextHint")}
                    onPress={() =>
                      patchAttempt(current()!.id, { hintsUsed: hintCount() + 1 })
                    }
                  />
                </View>
              </If>
            </View>
          </If>

          {/* Revealed explanation */}
          <If when={Boolean(attempt().revealed)}>
            <View class="rounded-lg bg-secondary/55 px-3 py-2.5 gap-1.5">
              <View class="flex-row items-center justify-between gap-2">
                <Text
                  class={`text-[11.5px] font-semibold ${attempt().correct === false ? "text-red-600 dark:text-red-400" : attempt().correct === true ? "text-emerald-600 dark:text-emerald-400" : "text-foreground"}`}
                >
                  {attempt().correct === true
                    ? t("sipUi.answerCorrect")
                    : attempt().correct === false
                      ? t("sipUi.answerIncorrect")
                      : t("sipUi.referenceAnswer")}
                </Text>
                <View class="flex-row items-center gap-1">
                  <SipButton
                    size="xs"
                    variant="ghost"
                    icon={RotateCcw}
                    label={() => t("sipUi.retry")}
                    onPress={() =>
                      patchAttempt(current()!.id, {
                        selectedIndex: undefined,
                        revealed: false,
                        correct: undefined,
                        flipped: false,
                      })
                    }
                  />
                </View>
              </View>
              <Text class="text-[12.5px] font-medium leading-[19px] text-foreground">
                {current()!.answerText}
              </Text>
              <If when={Boolean(current()!.explain) && current()!.explain !== current()!.answerText}>
                <Text class="text-[12px] leading-[18px] text-foreground/85">
                  {current()!.explain}
                </Text>
              </If>
              <AnchorPills
                anchors={current()!.anchors}
                onSeekSeconds={props.onSeekSeconds}
                onOpenSourceIndex={props.onOpenSourceIndex}
                onLinkPress={props.onLinkPress}
              />
              <If when={Boolean(props.onDiscussItem)}>
                <View class="items-start pt-0.5">
                  <SipButton
                    size="xs"
                    variant="secondary"
                    icon={MessageSquare}
                    label={() =>
                      attempt().correct === false
                        ? t("sipUi.explainMistake")
                        : t("sipUi.discussItem")
                    }
                    onPress={() =>
                      props.onDiscussItem?.(
                        t("sipUi.discussRecallPrompt", {
                          question: current()!.q,
                          answer: current()!.answerText,
                        }),
                        current()!.q
                      )
                    }
                  />
                </View>
              </If>
            </View>
          </If>
        </View>
      </View>
    </If>
  );
}

function LexiconBody(props: {
  items: SipUiLexiconItem[];
  state: () => SipUiUserState;
  meta: () => SipUiCardMeta;
  scope?: SipUiCardScope;
  onSeekSeconds?: (seconds: number) => void;
  onOpenSourceIndex?: (sourceIndex: number) => void;
  onLinkPress?: (event: { url: string }) => void;
}) {
  const addingTerm = signal<string | null>(null);
  const lookingTerm = signal<string | null>(null);
  const dictResults = signal<Record<string, string>>({});

  async function addToVocab(item: SipUiLexiconItem) {
    if (props.state().savedVocab?.[item.id] || addingTerm() === item.id) return;
    addingTerm.set(item.id);
    try {
      await sipApi.addVocabWord({
        word: item.term,
        ipa: item.pron,
        meaning: item.meaning,
        sentence: item.quote,
        episodeTitle: props.scope?.sourceTitle,
        sourceKind: props.scope?.surface,
        sourceUrl: props.scope?.sourceUrl,
      });
      updateSipUiCardState(props.meta(), (prev) => ({
        ...prev,
        savedVocab: { ...(prev.savedVocab ?? {}), [item.id]: true },
      }));
      recordSipUiBinding({
        meta: props.meta(),
        itemId: item.id,
        targetKind: "vocab",
        targetId: item.term,
      });
      notify(t("sipUi.addedVocab"));
    } catch (err) {
      notify(t("sipUi.addVocabFailed", { error: String(err) }), "error");
    } finally {
      if (addingTerm() === item.id) addingTerm.set(null);
    }
  }

  async function lookupDict(item: SipUiLexiconItem) {
    if (lookingTerm() === item.id) return;
    lookingTerm.set(item.id);
    try {
      const res = await sipApi.lookupVocab(item.term, item.quote);
      const summary =
        (res as { meaning?: string; definition?: string; zh?: string }).meaning ||
        (res as { meaning?: string; definition?: string; zh?: string }).zh ||
        (res as { meaning?: string; definition?: string; zh?: string }).definition ||
        t("sipUi.dictNotFound");
      dictResults.set({ ...dictResults(), [item.id]: summary });
    } catch {
      dictResults.set({ ...dictResults(), [item.id]: t("sipUi.dictNotFound") });
    } finally {
      if (lookingTerm() === item.id) lookingTerm.set(null);
    }
  }

  return (
    <View class="p-3 gap-2">
      <Each of={props.items} key="index">
        {(item) => {
          const masked = () =>
            Boolean(props.state().quizOverlay) && !props.state().quizRevealed?.[item().id];
          const savedVocab = () => Boolean(props.state().savedVocab?.[item().id]);
          const revealOne = () => {
            updateSipUiCardState(props.meta(), (prev) => ({
              ...prev,
              quizRevealed: { ...(prev.quizRevealed ?? {}), [item().id]: true },
            }));
          };
          return (
            <View class="rounded-xl border border-border/65 bg-card/85 px-3 py-2.5 gap-1.5">
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-baseline gap-1.5 min-w-0 flex-1 flex-wrap">
                  <Text class="text-[13.5px] font-semibold text-foreground">{item().term}</Text>
                  <If when={Boolean(item().pron)}>
                    <Text class="text-[11px] font-mono text-muted-foreground">{item().pron}</Text>
                  </If>
                </View>
                <View class="flex-row items-center gap-1 shrink-0">
                  <SipButton
                    size="xs"
                    variant="ghost"
                    icon={Search}
                    loading={() => lookingTerm() === item().id}
                    label={() => t("sipUi.lookupDict")}
                    onPress={() => void lookupDict(item())}
                  />
                  <SipButton
                    testID={`sip-ui-vocab-add-${item().term}`}
                    size="xs"
                    variant={() => (savedVocab() ? "success" : "secondary")}
                    loading={() => addingTerm() === item().id}
                    done={savedVocab}
                    doneLabel={t("sipUi.addedVocabShort")}
                    label={() => t("sipUi.addVocab")}
                    onPress={() => void addToVocab(item())}
                  />
                </View>
              </View>
              <If
                when={!masked()}
                else={
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={revealOne}
                    class="rounded-lg bg-secondary/70 px-2.5 py-1.5 flex-row items-center gap-1.5 hover:bg-accent active:opacity-75"
                  >
                    <Ico icon={Eye} size={11.5} class="text-muted-foreground" />
                    <Text class="text-[11.5px] text-muted-foreground">
                      {t("sipUi.tapToRevealMeaning")}
                    </Text>
                  </View>
                }
              >
                <Text class="text-[12.5px] leading-[19px] text-foreground/90">
                  {item().meaning}
                </Text>
                <If when={Boolean(item().quote)}>
                  <View class="rounded-lg bg-secondary/45 px-2.5 py-1.5">
                    <Text class="text-[12px] leading-[18px] text-foreground/80">
                      {item().quote}
                    </Text>
                  </View>
                </If>
                <If when={Boolean(item().nuance)}>
                  <Text class="text-[11.5px] leading-[17px] text-muted-foreground">
                    {`${t("sipUi.nuancePrefix")}${item().nuance}`}
                  </Text>
                </If>
                <If when={Boolean(dictResults()[item().id])}>
                  <View class="rounded-lg bg-secondary/55 px-2.5 py-1.5">
                    <Text class="text-[11.5px] leading-[17px] text-foreground/85">
                      {`${t("sipUi.dictPrefix")}${dictResults()[item().id]}`}
                    </Text>
                  </View>
                </If>
                <AnchorPills
                  anchors={item().anchors}
                  onSeekSeconds={props.onSeekSeconds}
                  onOpenSourceIndex={props.onOpenSourceIndex}
                  onLinkPress={props.onLinkPress}
                />
              </If>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

export function SipUiCard(props: SipUiCardProps) {
  const width = signal(600);
  const compact = () => width() < 460;
  const copied = signal(false);
  const savingAll = signal(false);
  const evolving = signal(false);

  const meta = (): SipUiCardMeta => {
    const c = props.card();
    return {
      surface: props.scope?.surface ?? "assistant",
      scopeId: props.scope?.scopeId ?? "main",
      messageId: props.scope?.messageId ?? c.id,
      cardIndex: props.cardIndex,
      contentHash: c.contentHash,
      kind: c.kind,
      preview: props.scope?.preview ?? c.streaming,
    };
  };

  const state = () => getSipUiCardState(meta());

  effect(() => {
    const m = meta();
    if (!m.preview && !props.card().streaming) {
      commitSipUiPreviewState(m);
    }
  });

  // Resolve active evolved version if user clicked in-place evolve
  const displayCard = computed<SipUiCardData>(() => {
    const base = props.card();
    const st = state();
    const ver = st.activeVersion ?? 1;
    if (ver > 1 && st.revisions && st.revisions.length > 0) {
      const rev = st.revisions.find((r) => r.version === ver);
      if (rev) {
        return parseSipUiBlock(base.kind, rev.code, false, props.cardIndex, props.scope?.anchorValidator);
      }
    }
    return base;
  });

  const info = () => kindMeta(displayCard().kind);
  const canQuizOverlay = () => displayCard().kind !== "recall" && !displayCard().streaming;
  const quizActive = () => Boolean(state().quizOverlay);
  const allVersions = () => {
    const revs = state().revisions ?? [];
    return revs.length > 0 ? [1, ...revs.map((r) => r.version)] : [];
  };
  const savedCardNote = () => Boolean(state().savedNotes?.__card__);

  async function copyMarkdown() {
    try {
      await Clipboard.writeText(sipUiToMarkdown(displayCard(), state()));
      copied.set(true);
      notify(t("sipUi.copied"));
      setTimeout(() => copied.set(false), 1600);
    } catch {
      notify(t("sipUi.copyFailed"), "error");
    }
  }

  async function saveNoteItem(itemId: string, quote: string, note: string) {
    try {
      const res = await sipApi.addHighlight({
        sourceKind: props.scope?.surface === "media" ? "media" : props.scope?.surface === "book" ? "book" : "article",
        sourceId: props.scope?.scopeId || displayCard().id,
        sourceTitle: props.scope?.sourceTitle || displayCard().title,
        sourceAuthor: props.scope?.sourceAuthor || "Sip",
        sourceUrl: props.scope?.sourceUrl || "",
        quoteOrig: quote.slice(0, 600),
        note: note.slice(0, 1200),
        color: "amber",
      });
      updateSipUiCardState(meta(), (prev) => ({
        ...prev,
        savedNotes: { ...(prev.savedNotes ?? {}), [itemId]: true },
      }));
      if (res.highlight?.id) {
        recordSipUiBinding({
          meta: meta(),
          itemId,
          targetKind: "highlight",
          targetId: res.highlight.id,
        });
      }
      notify(t("sipUi.savedNote"));
    } catch (err) {
      notify(t("sipUi.saveNoteFailed", { error: String(err) }), "error");
    }
  }

  async function evolveCard() {
    if (evolving() || displayCard().streaming) return;
    evolving.set(true);
    try {
      const c = displayCard();
      const directive =
        c.kind === "recall"
          ? "请保留原格式，把题目难度略微提升并新增 1 道变式题"
          : c.kind === "compare"
            ? "请保留原格式，补充 1 个最有区分度的对比维度"
            : "请保留原格式，精炼表达并补充 1 条关键细节";
      const res = await sipApi.evolveAiCard({
        kind: c.kind,
        currentCode: c.rawCode,
        directive,
        providerId: activeChatProviderId() || undefined,
        model: activeChatModel() || undefined,
      });
      if (!res.evolvedCode?.trim()) throw new Error("empty");
      updateSipUiCardState(meta(), (prev) => {
        const existing = prev.revisions ?? [];
        const nextVer = (existing.at(-1)?.version ?? 1) + 1;
        return {
          ...prev,
          activeVersion: nextVer,
          revisions: [
            ...existing,
            {
              version: nextVer,
              code: res.evolvedCode.trim(),
              directive,
              createdAt: Date.now(),
            },
          ],
        };
      });
      notify(t("sipUi.evolvedDone"));
    } catch (err) {
      notify(t("sipUi.evolveFailed", { error: String(err) }), "error");
    } finally {
      evolving.set(false);
    }
  }

  return (
    <View
      testID={`sip-ui-card-${displayCard().kind}`}
      onLayout={(e) => {
        const w = Math.floor(e.bounds.size.width);
        if (w > 120) width.set(w);
      }}
      class="rounded-2xl border border-border bg-muted/25 overflow-hidden my-1"
    >
      {/* Unified header bar */}
      <View class="flex-row items-center justify-between gap-2 px-3 py-2 border-b border-border/70 bg-card/80">
        <View class="flex-row items-center gap-2 min-w-0 flex-1">
          <View
            class="w-6 h-6 rounded-lg items-center justify-center shrink-0"
            style={{ backgroundColor: "rgba(212, 99, 30, 0.12)" }}
          >
            <Ico icon={info().icon} size={13} class="text-sip-accent" />
          </View>
          <View class="min-w-0 flex-1">
            <Text class="text-[12.5px] font-semibold text-foreground line-clamp-1">
              {displayCard().title}
            </Text>
            <Text class="text-[10.5px] text-muted-foreground line-clamp-1">
              {displayCard().streaming
                ? t("sipUi.streamingStatus", { kind: info().label, count: displayCard().itemCount })
                : `${info().label} · ${t("sipUi.itemCount", { count: displayCard().itemCount })}`}
            </Text>
          </View>
        </View>

        <View class="flex-row items-center gap-1 shrink-0">
          {/* Version pills when evolved */}
          <If when={allVersions().length > 1}>
            <View class="flex-row items-center rounded-md border border-border bg-secondary/40 p-0.5 gap-0.5">
              <Each of={allVersions()} key="index">
                {(v) => {
                  const active = () => (state().activeVersion ?? 1) === v();
                  return (
                    <View
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={`px-1.5 py-0.5 rounded ${active() ? "bg-card" : "hover:bg-accent"} active:opacity-75`}
                      onPress={() =>
                        updateSipUiCardState(meta(), (prev) => ({
                          ...prev,
                          activeVersion: v(),
                        }))
                      }
                    >
                      <Text class={`text-[10px] font-mono ${active() ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
                        {`v${v()}`}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>

          {/* Offline in-place Quiz Me toggle */}
          <If when={canQuizOverlay()}>
            <SipButton
              testID={`sip-ui-quiz-toggle-${displayCard().kind}`}
              size="xs"
              variant={() => (quizActive() ? "primary" : "secondary")}
              label={() => (quizActive() ? t("sipUi.exitQuiz") : t("sipUi.quizMe"))}
              onPress={() =>
                updateSipUiCardState(meta(), (prev) => ({
                  ...prev,
                  quizOverlay: !prev.quizOverlay,
                  quizRevealed: prev.quizOverlay ? prev.quizRevealed : {},
                }))
              }
            />
          </If>

          {/* In-place Evolve */}
          <If when={!displayCard().streaming && !props.scope?.preview}>
            <View
              testID="sip-ui-evolve-btn"
              role="button"
              style={{ cursor: evolving() ? "default" : "pointer", width: 26, height: 26 }}
              class="rounded-lg border border-border bg-card items-center justify-center hover:bg-accent active:opacity-75"
              onPress={() => void evolveCard()}
            >
              <SipTooltip label={() => (evolving() ? t("sipUi.evolving") : t("sipUi.evolve"))} />
              <If when={evolving()} else={<Ico icon={RefreshCw} size={11.5} class="text-muted-foreground" />}>
                <SipSpinner size={11} />
              </If>
            </View>
          </If>

          {/* Save whole card as note */}
          <If when={!displayCard().streaming}>
            <View
              testID="sip-ui-save-note-btn"
              role="button"
              style={{ cursor: savingAll() ? "default" : "pointer", width: 26, height: 26 }}
              class="rounded-lg border border-border bg-card items-center justify-center hover:bg-accent active:opacity-75"
              onPress={() => {
                if (savingAll() || savedCardNote()) return;
                savingAll.set(true);
                void saveNoteItem(
                  "__card__",
                  displayCard().title,
                  sipUiToMarkdown(displayCard(), state())
                ).finally(() => savingAll.set(false));
              }}
            >
              <SipTooltip label={() => (savedCardNote() ? t("sipUi.savedNote") : t("sipUi.saveNote"))} />
              <If when={savingAll()} else={<Ico icon={savedCardNote() ? Check : Feather} size={11.5} class={savedCardNote() ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"} />}>
                <SipSpinner size={11} />
              </If>
            </View>
          </If>

          {/* Copy as Markdown */}
          <View
            testID="sip-ui-copy-btn"
            role="button"
            style={{ cursor: "pointer", width: 26, height: 26 }}
            class="rounded-lg border border-border bg-card items-center justify-center hover:bg-accent active:opacity-75"
            onPress={() => void copyMarkdown()}
          >
            <SipTooltip label={() => (copied() ? t("sipUi.copied") : t("sipUi.copyMd"))} />
            <Ico
              icon={copied() ? Check : Copy}
              size={11.5}
              class={copied() ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"}
            />
          </View>
        </View>
      </View>

      {/* Body by primitive */}
      <If when={displayCard().kind === "digest" && Boolean(displayCard().digestItems?.length)}>
        <DigestBody
          items={displayCard().digestItems ?? []}
          state={state}
          meta={meta}
          compact={compact}
          onSeekSeconds={props.onSeekSeconds}
          onOpenSourceIndex={props.onOpenSourceIndex}
          onLinkPress={props.onLinkPress}
          onDiscussItem={props.onDiscussItem}
          onSaveItem={saveNoteItem}
        />
      </If>
      <If when={displayCard().kind === "compare" && Boolean(displayCard().compareData?.rows.length)}>
        <CompareBody
          data={displayCard().compareData!}
          state={state}
          meta={meta}
          compact={compact}
          onSeekSeconds={props.onSeekSeconds}
          onOpenSourceIndex={props.onOpenSourceIndex}
          onLinkPress={props.onLinkPress}
          onDiscussItem={props.onDiscussItem}
        />
      </If>
      <If when={displayCard().kind === "sequence" && Boolean(displayCard().sequenceData?.items.length)}>
        <SequenceBody
          data={displayCard().sequenceData!}
          state={state}
          meta={meta}
          onSeekSeconds={props.onSeekSeconds}
          onOpenSourceIndex={props.onOpenSourceIndex}
          onLinkPress={props.onLinkPress}
        />
      </If>
      <If when={displayCard().kind === "recall" && Boolean(displayCard().recallData?.items.length)}>
        <RecallBody
          data={displayCard().recallData!}
          state={state}
          meta={meta}
          onSeekSeconds={props.onSeekSeconds}
          onOpenSourceIndex={props.onOpenSourceIndex}
          onLinkPress={props.onLinkPress}
          onDiscussItem={props.onDiscussItem}
        />
      </If>
      <If when={displayCard().kind === "lexicon" && Boolean(displayCard().lexiconItems?.length)}>
        <LexiconBody
          items={displayCard().lexiconItems ?? []}
          state={state}
          meta={meta}
          scope={props.scope}
          onSeekSeconds={props.onSeekSeconds}
          onOpenSourceIndex={props.onOpenSourceIndex}
          onLinkPress={props.onLinkPress}
        />
      </If>
    </View>
  );
}
