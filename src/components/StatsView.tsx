/**
 * [INPUT]: depends on nsh primitives (Canvas, colorScheme, computed, effect, Image, Scroll, signal, Text, View), sipApi, appStore, bookStore, fonts, tokens, Icons, SipArt, SipButton, SipPixelFriend
 * [OUTPUT]: 统计以条为单位显示文章和单集收藏总数。exports StatsView unified cross-modal Learning Stats & Analytics Studio surpassing SubCast (Podcast/Video + Books + WeRead + Articles + Social + Highlights + Vocab)
 * [POS]: Full-width Knowledge Studio view inside KnowledgeHub (reachable from Sidebar「书房 › 知识本」or Cmd+K)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Canvas, cleanup, colorScheme, computed, effect, Image, Scroll, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import {
  notify,
  openDiscoverPage,
  openEpisode,
  openSettingsPage,
  selectChannel,
  sidebarVisible,
  sipSettings,
  startAiStreamPoll,
} from "../store/appStore";
import { openBookReader } from "../store/bookStore";
import type { StatsHeatmapDay, StatsOverviewPayload, StatsRange, StatsTopSource } from "../types";
import { resolveFontFamily } from "../utils/fonts";
import { t } from "../utils/i18n";
import { sipButtonTransition, sipColorTransition, sipPressStyle } from "../utils/motion";
import { activeThemePalette, SIP_ACCENT, SIP_LAYOUT } from "../utils/tokens";
import {
  BarChart3,
  BookOpen,
  Clock,
  Feather,
  Flame,
  GraduationCap,
  Headphones,
  Highlighter,
  Ico,
  MessageCircle,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Rss,
} from "./Icons";
import { SipListSkeleton, SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipSegmentedControl } from "./SipChrome";
import { SipCountingNumber } from "./SipMotion";
import { SipEmptyState } from "./SipEmptyState";
import { SipTooltip } from "./SipTooltip";

const RANGES: { id: StatsRange; label: () => string }[] = [
  { id: "week", label: () => t("stats.rangeWeek") },
  { id: "month", label: () => t("stats.rangeMonth") },
  { id: "year", label: () => t("stats.rangeYear") },
  { id: "all", label: () => t("stats.rangeAll") },
];

const MODALITY_COLORS: Record<string, string> = {
  media: "#E96F1A",
  book: "#0F766E",
  article: "#4F46E5",
  social: "#D97706",
  vocab: "#15803D",
};

const TOPIC_COLORS = ["#E96F1A", "#0F766E", "#4F46E5", "#D97706", "#0284C7", "#9333EA", "#78716C"];

const PERSONAS: { from: number; name: string; line: string }[] = [
  { from: 0, name: "深夜守灯人", line: "世界睡着的时候，你在书房与思想对谈。" },
  { from: 5, name: "晨读者", line: "一天还没喧嚣起来，你已经先吸收了一段新知。" },
  { from: 9, name: "上午派", line: "你把一天最清醒的专注留给了学习。" },
  { from: 12, name: "午后漫步者", line: "午饭之后，是你和文章、播客与书页的约会。" },
  { from: 17, name: "归途听客", line: "暮色降临，你在归途里把碎片时间织成完整思考。" },
  { from: 20, name: "夜航者", line: "夜里安静，最适合把一本好书或一期长对谈细品完。" },
];

function personaOf(h: number) {
  return [...PERSONAS].reverse().find((p) => h >= p.from) ?? PERSONAS[5];
}

function formatSpan(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} 秒`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${h} 小时 ${rem} 分` : `${h} 小时`;
}

function equivalentCopy(totalSec: number): { text: string; basis: string } {
  const tiers = [
    { secs: 13 * 3600, one: "一次北京直飞纽约", many: (n: number) => `${n} 次北京直飞纽约`, basis: "按单程约 13 小时" },
    { secs: 4.5 * 3600, one: "一趟京沪高铁", many: (n: number) => `${n} 趟京沪高铁`, basis: "按单程约 4.5 小时" },
    { secs: 2 * 3600, one: "一部完整电影", many: (n: number) => `${n} 部电影`, basis: "按每部约 2 小时" },
    { secs: 4 * 60, one: "一首歌的时间", many: (n: number) => `${n} 首歌`, basis: "按每首约 4 分钟" },
  ];
  const hit = tiers.find((t) => totalSec >= t.secs) ?? tiers[tiers.length - 1];
  const raw = Math.round((totalSec / hit.secs) * 10) / 10;
  const shown = raw >= 10 ? Math.round(raw) : raw;
  return { text: raw < 1.15 ? hit.one : hit.many(shown), basis: hit.basis };
}

function kindLabel(k: string): string {
  switch (k) {
    case "media":
      return "音视频";
    case "book":
      return "电子书";
    case "social":
      return "动态";
    case "vocab":
      return "生词";
    case "highlight":
      return "金句";
    default:
      return "文章";
  }
}

/** 24-Hour Native Canvas Radial Bio-Clock (midnight at top; peak 3h window in Sip Brand Orange) */
function BioClockCanvas(props: { hours: () => number[]; peak: () => number }) {
  const dark = () => colorScheme() === "dark";
  return (
    <Canvas
      style={{ width: 210, height: 210 }}
      draw={(cx) => {
        const hrs = props.hours();
        const peak = props.peak();
        const max = Math.max(1, ...hrs);
        const c = 105;
        const r0 = 42;
        const maxLen = 52;
        const isDark = dark();

        cx.clearRect(0, 0, 210, 210);

        // Inner paper dial ring
        cx.beginPath();
        cx.arc(c, c, r0 - 5, 0, Math.PI * 2);
        cx.fillStyle = isDark ? "#23211E" : "#F7F5F0";
        cx.fill();
        cx.lineWidth = 1;
        cx.strokeStyle = isDark ? "rgba(255,255,255,0.08)" : "rgba(24,23,21,0.08)";
        cx.stroke();

        // Outer subtle reference ring
        cx.beginPath();
        cx.arc(c, c, r0 + maxLen * 0.55, 0, Math.PI * 2);
        cx.strokeStyle = isDark ? "rgba(255,255,255,0.05)" : "rgba(24,23,21,0.05)";
        cx.stroke();

        cx.lineCap = "round";
        for (let h = 0; h < 24; h++) {
          const v = hrs[h] ?? 0;
          const a = (h / 24) * Math.PI * 2 - Math.PI / 2 + Math.PI / 24;
          const len = v > 0 ? 7 + (maxLen - 7) * Math.sqrt(v / max) : 3;
          const inPeak = (h - peak + 24) % 24 < 3;
          cx.beginPath();
          cx.moveTo(c + Math.cos(a) * r0, c + Math.sin(a) * r0);
          cx.lineTo(c + Math.cos(a) * (r0 + len), c + Math.sin(a) * (r0 + len));
          cx.lineWidth = v > 0 ? (inPeak ? 5.2 : 4.2) : 2.2;
          cx.strokeStyle =
            v <= 0
              ? isDark
                ? "rgba(255,255,255,0.12)"
                : "rgba(24,23,21,0.12)"
              : inPeak
                ? "#E96F1A"
                : isDark
                  ? "#7A746A"
                  : "#A69F95";
          cx.stroke();
        }

        // Cardinal clock markers (0, 6, 12, 18)
        cx.fillStyle = isDark ? "#9E9A93" : "#7A7670";
        cx.font = "600 10px -apple-system, sans-serif";
        cx.textAlign = "center";
        cx.textBaseline = "middle";
        for (const h of [0, 6, 12, 18]) {
          const a = (h / 24) * Math.PI * 2 - Math.PI / 2;
          cx.fillText(String(h), c + Math.cos(a) * (r0 - 15), c + Math.sin(a) * (r0 - 15));
        }
      }}
    />
  );
}

export function StatsView(props: { embedded?: boolean } = {}) {
  const range = signal<StatsRange>("month");
  const data = signal<StatsOverviewPayload | null>(null);
  const loading = signal(true);
  const error = signal<string | null>(null);
  const growthTab = signal<"ears" | "vocab">("ears");
  const heatmapMode = signal<"all" | "media" | "read" | "knowledge">("all");
  const pickedDayKey = signal<string | null>(null);

  // AI Cross-Modal Portrait streaming state
  const portraitText = signal<string | null>(null);
  const portraitBusy = signal(false);
  const portraitStream = signal("");
  const portraitError = signal("");
  let stopStreamPoll: (() => void) | null = null;

  cleanup(() => {
    stopStreamPoll?.();
    stopStreamPoll = null;
  });

  let statsReqSeq = 0;
  async function loadStats(r: StatsRange) {
    const seq = ++statsReqSeq;
    loading.set(true);
    error.set(null);
    portraitError.set("");
    try {
      const res = await sipApi.getStatsOverview(r);
      if (seq !== statsReqSeq || range() !== r) return;
      data.set(res);
      portraitText.set(res.portrait ?? null);
    } catch (e) {
      if (seq === statsReqSeq && range() === r) {
        error.set(String(e));
      }
    } finally {
      if (seq === statsReqSeq && range() === r) loading.set(false);
    }
  }

  effect(() => {
    const r = range();
    void loadStats(r);
  });

  const activeFontFamily = computed(() => resolveFontFamily(sipSettings().fontFamily));
  const rangeLabel = computed(() => RANGES.find((r) => r.id === range())?.label() ?? t("stats.rangeMonth"));

  async function runPortrait() {
    if (portraitBusy()) return;
    const r = range();
    const key = `stats_portrait:${r}:${Date.now()}`;
    portraitBusy.set(true);
    portraitStream.set("");
    portraitError.set("");
    stopStreamPoll?.();
    stopStreamPoll = startAiStreamPoll(
      key,
      (text) => portraitStream.set(text),
      undefined,
      180
    );
    try {
      const res = await sipApi.generateStatsPortrait(r, key);
      if (range() === r) {
        portraitText.set(res.text);
        notify(`已生成跨模态学习画像（${res.model}）`);
      }
    } catch (e) {
      portraitError.set(String(e));
    } finally {
      stopStreamPoll?.();
      stopStreamPoll = null;
      portraitBusy.set(false);
      portraitStream.set("");
    }
  }

  function openSource(src: StatsTopSource) {
    if (src.kind === "media") {
      if (src.id) {
        void selectChannel({ mode: "media", showId: src.id, label: src.title });
      } else if (src.itemId) {
        void selectChannel({ mode: "media", label: src.title });
        void openEpisode(src.itemId);
      }
    } else if (src.kind === "book" && src.id) {
      void openBookReader(src.id);
    } else if (src.kind === "social" && src.id) {
      void selectChannel({ mode: "social", feedId: src.id, label: src.title });
    } else if (src.kind === "article") {
      void selectChannel({ mode: "qiaomu", label: "精选栏目" });
    }
  }

  function heatmapValue(d: StatsHeatmapDay): number {
    switch (heatmapMode()) {
      case "media":
        return d.mediaSec;
      case "read":
        return d.bookSec + d.articleSec + d.socialSec + d.articlesRead * 120 + d.socialRead * 30;
      case "knowledge":
        return d.highlights * 180 + (d.vocabReviews + d.vocabAdded) * 45;
      default:
        return d.score;
    }
  }

  function heatmapLevel(val: number): 0 | 1 | 2 | 3 | 4 {
    if (val <= 0) return 0;
    if (val < 600) return 1;
    if (val < 1800) return 2;
    if (val < 3600) return 3;
    return 4;
  }

  function cellBg(lvl: 0 | 1 | 2 | 3 | 4, future: boolean): string {
    const dark = colorScheme() === "dark";
    if (future) return "transparent";
    if (dark) {
      return ["#24221F", "#472A14", "#7C3D12", "#B8510F", "#E96F1A"][lvl];
    }
    return ["#EFECE7", "#FDE3CC", "#F8BE8C", "#F09144", "#E96F1A"][lvl];
  }

  const heatmapWeeks = computed(() => {
    const list = data()?.heatmap ?? [];
    const cols: { days: StatsHeatmapDay[]; monthLabel: string }[] = [];
    for (let i = 0; i < list.length; i += 7) {
      const slice = list.slice(i, i + 7);
      let monthLabel = "";
      if (slice.length > 0) {
        const d = new Date(`${slice[0].day}T12:00:00`);
        if (d.getDate() <= 7) {
          monthLabel = `${d.getMonth() + 1}月`;
        }
      }
      cols.push({ days: slice, monthLabel });
    }
    return cols;
  });

  const pickedDay = computed(() => {
    const k = pickedDayKey();
    if (!k) return null;
    return data()?.heatmap.find((d) => d.day === k) ?? null;
  });

  function KpiTile(props: {
    label: string;
    value: string;
    numeric?: () => number;
    format?: (n: number) => string;
    sub?: string;
    accent?: boolean;
  }) {
    const valClass = props.accent
      ? "text-[20px] font-semibold font-mono text-sip-accent"
      : "text-[20px] font-semibold font-mono text-foreground";
    return (
      <View
        class="flex-1 min-w-0 rounded-xl bg-muted/45 px-3.5 py-2.5 gap-0.5"
        style={{ minWidth: 140 }}
      >
        <Text class="text-[11px] font-medium text-muted-foreground">{props.label}</Text>
        <If
          when={Boolean(props.numeric)}
          else={<Text class={valClass}>{props.value}</Text>}
        >
          <SipCountingNumber
            value={props.numeric!}
            format={props.format}
            class={valClass}
          />
        </If>
        <If when={Boolean(props.sub)}>
          <Text class="line-clamp-1 text-[11px] text-muted-foreground">{props.sub}</Text>
        </If>
      </View>
    );
  }

  return (
    <View testID="stats-view" class="flex-1 flex-col bg-background overflow-hidden">
      {/* Embedded Single Unified Contextual Toolbar */}
      <If when={props.embedded}>
        <View class="border-b border-border/60 bg-background px-8 py-2 items-center">
          <View class="w-full flex-row flex-wrap items-center justify-end gap-2" style={{ maxWidth: 880 }}>
            <View class="flex-row items-center gap-2">
              <SipSegmentedControl<StatsRange>
                size="sm"
                options={() => RANGES.map((r) => ({ id: r.id, label: r.label(), testID: `stats-range-${r.id}` }))}
                value={range}
                onChange={(id) => range.set(id)}
              />
              <View
                onPress={() => {
                  if (!loading()) void loadStats(range());
                }}
                role="button"
                accessibilityLabel="刷新统计"
                tooltip={<SipTooltip label="刷新统计" />}
                activeStyle={sipPressStyle(loading(), 0.93)}
                style={{ cursor: "pointer", ...sipButtonTransition() }}
                class="p-1.5 rounded-lg border border-border/75 bg-card hover:bg-muted/60"
              >
                <If
                  when={loading()}
                  else={<Ico icon={RefreshCw} size={13} class="text-muted-foreground" />}
                >
                  <SipSpinner size={13} />
                </If>
              </View>
            </View>
          </View>
        </View>
      </If>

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
              accessibilityLabel={sidebarVisible() ? "收起边栏" : "展开边栏"}
              tooltip={<SipTooltip label={() => (sidebarVisible() ? "收起边栏" : "展开边栏")} />}
              style={{ cursor: "pointer" }}
              class="p-1.5 rounded-md hover:bg-accent active:opacity-75"
            >
              <Ico
                icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
                size={15}
                class="text-muted-foreground"
              />
            </View>
            <Ico icon={BarChart3} size={15} class={SIP_ACCENT.icon} />
            <Text class="text-[14px] font-semibold text-foreground">学习统计</Text>
          </View>
        </View>
      </If>

      <Scroll smoothWheel class="flex-1" contentClass="px-8 py-6 items-center">
        <View class="w-full flex-col gap-5 pb-12" style={{ maxWidth: 880 }}>
          {/* Editorial Header + Time Range Switcher (standalone only) */}
          <If when={!props.embedded}>
            <View class="flex-row flex-wrap items-center justify-between gap-3">
              <View class="flex-col gap-0.5">
                <View class="flex-row items-center gap-2">
                  <Ico icon={BarChart3} size={17} class={SIP_ACCENT.icon} />
                  <Text class="text-[22px] font-semibold tracking-tight text-foreground">
                    学习统计
                  </Text>
                </View>
                <Text class="text-[12px] text-muted-foreground">
                  统一聚合播客视频、电子书、文章、社交动态、金句与生词 · 数据仅存在你的本机
                </Text>
              </View>

              <View class="flex-row items-center gap-2">
                <SipSegmentedControl<StatsRange>
                  size="sm"
                  options={() => RANGES.map((r) => ({ id: r.id, label: r.label(), testID: `stats-range-${r.id}` }))}
                  value={range}
                  onChange={(id) => range.set(id)}
                />
                <View
                  onPress={() => {
                    if (!loading()) void loadStats(range());
                  }}
                  role="button"
                  accessibilityLabel="刷新统计"
                  tooltip={<SipTooltip label="刷新统计" />}
                  activeStyle={sipPressStyle(loading(), 0.93)}
                  style={{ cursor: "pointer", ...sipButtonTransition() }}
                  class="p-1.5 rounded-lg border border-border/75 bg-card hover:bg-muted/60"
                >
                  <If
                    when={loading()}
                    else={<Ico icon={RefreshCw} size={13} class="text-muted-foreground" />}
                  >
                    <SipSpinner size={13} />
                  </If>
                </View>
              </View>
            </View>
          </If>

          <If when={loading() && !data()}>
            <SipListSkeleton rows={6} />
          </If>

          <If when={Boolean(error())}>
            <View class="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50/70 dark:bg-rose-950/25 p-5">
              <Text class="text-[13px] text-rose-700 dark:text-rose-300">
                {`加载统计失败：${error()}`}
              </Text>
            </View>
          </If>

          <If when={data()}>
            {(st) => (
              <If
                when={st().hasAnyData}
                else={
                  <View class="rounded-xl border border-border/75 bg-card">
                    <SipEmptyState
                      kind="read"
                      title="学习档案待开启"
                      hint="阅读、听播客、划线与背词都会沉淀在这里"
                    >
                      <SipButton
                        label="探索发现"
                        size="sm"
                        variant="primary"
                        onPress={() => openDiscoverPage()}
                      />
                      <SipButton
                        label="听一集播客"
                        size="sm"
                        variant="secondary"
                        onPress={() => void selectChannel({ mode: "media", label: "全部音视频" })}
                      />
                    </SipEmptyState>
                  </View>
                }
              >
                <View class="flex-col gap-5">
                  {/* ── 1. HERO NARRATIVE + 6-METRIC UNIFIED KPI STRIP ─────────── */}
                  <View class="rounded-xl border border-border/75 bg-card p-6 gap-4">
                    <View class="gap-1.5">
                      <Text
                        class="text-[20px] leading-[30px] font-medium text-foreground"
                        style={{ fontFamily: activeFontFamily() }}
                      >
                        {st().totals.totalSeconds >= 60
                          ? `${rangeLabel()}，你在细品沉浸学习了 ${formatSpan(st().totals.totalSeconds)}，相当于 ${equivalentCopy(st().totals.totalSeconds).text}。`
                          : `${rangeLabel()}已留下 ${st().totals.articlesRead + st().totals.socialRead + st().totals.highlights + st().vocab.total} 条跨模态知识足迹，继续细品，这里会越来越丰厚。`}
                      </Text>
                      <View class="flex-row flex-wrap items-center gap-3">
                        <If when={st().totals.estimatedForeignWords >= 300}>
                          <Text class="text-[12.5px] text-muted-foreground">
                            {`外语输入约 ${st().totals.estimatedForeignWords.toLocaleString()} 词`}
                          </Text>
                        </If>
                        <If when={st().totals.totalSeconds >= 60}>
                          <Text class="text-[12.5px] text-muted-foreground">
                            {`· ${equivalentCopy(st().totals.totalSeconds).basis}`}
                          </Text>
                        </If>
                        <If when={st().totals.highlights > 0}>
                          <Text class="text-[12.5px] text-sip-accent">
                            {`· 平均每小时沉淀 ${st().totals.outputPerHour} 条金句/词条`}
                          </Text>
                        </If>
                      </View>
                    </View>

                    {/* 3x2 Clean Borderless KPI Grid */}
                    <View class="flex-col gap-2.5 border-t border-border/60 pt-4">
                      <View class="flex-row gap-2.5">
                        <KpiTile
                          label="沉浸总时长"
                          value={formatSpan(st().totals.totalSeconds)}
                          sub={`活跃 ${st().streak.activeDays} 天`}
                          accent
                        />
                        <KpiTile
                          label="连续学习"
                          value={`${st().streak.current} 天`}
                          numeric={() => st().streak.current}
                          format={(n) => `${n} 天`}
                          sub={
                            st().streak.best > st().streak.current
                              ? `历史最长 ${st().streak.best} 天`
                              : "保持每日输入"
                          }
                        />
                        <KpiTile
                          label="播客与视频"
                          value={`${st().totals.episodesHeard} 集`}
                          numeric={() => st().totals.episodesHeard}
                          format={(n) => `${n} 集`}
                          sub={
                            st().totals.mediaSeconds > 0
                              ? `听完 ${st().totals.episodesFinished} 集 · 字幕 ${Math.round((st().totals.translatedSeconds / Math.max(1, st().totals.mediaSeconds)) * 100)}%`
                              : "暂无音视频时长"
                          }
                        />
                      </View>
                      <View class="flex-row gap-2.5">
                        <KpiTile
                          label="文章与书架"
                          value={`${st().totals.articlesRead} 篇`}
                          numeric={() => st().totals.articlesRead}
                          format={(n) => `${n} 篇`}
                          sub={`图书 ${st().totals.booksActive + st().totals.wereadBooks} 本 · 动态 ${st().totals.socialRead} 条`}
                        />
                        <KpiTile
                          label="金句与收藏"
                          value={`${st().totals.highlights} 条`}
                          numeric={() => st().totals.highlights}
                          format={(n) => `${n} 条`}
                          sub={t("stats.savedTotal", { n: st().totals.bookmarks })}
                        />
                        <KpiTile
                          label="生词与记住率"
                          value={
                            st().vocab.retention != null
                              ? `${st().vocab.retention}%`
                              : `${st().vocab.total} 词`
                          }
                          numeric={() => st().vocab.retention ?? st().vocab.total}
                          format={(n) => (st().vocab.retention != null ? `${n}%` : `${n} 词`)}
                          sub={`已掌握 ${st().vocab.mastered} / ${st().vocab.total} · 近7天复习 ${st().vocab.weekReviews}`}
                        />
                      </View>
                    </View>
                  </View>

                  {/* ── 2. MODALITY BALANCE RIBBON ("知识食谱 · 多模态配比") ───── */}
                  <View class="rounded-xl border border-border/75 bg-card p-5 gap-3.5">
                    <View class="flex-row items-center justify-between">
                      <Text class="text-[14.5px] font-semibold text-foreground">
                        知识食谱 · 多模态配比
                      </Text>
                      <Text class="text-[11.5px] text-muted-foreground">
                        把碎片化视听、阅读与记忆汇成同一份学习时间账本
                      </Text>
                    </View>

                    {/* Sleek Stacked Proportional Ribbon */}
                    <View class="w-full flex-row rounded-full overflow-hidden bg-muted/70" style={{ height: 8 }}>
                      <Each of={st().modalities.filter((m) => m.seconds > 0)}>
                        {(m) => (
                          <View
                            style={{
                              width: `${Math.max(2, m().pct)}%`,
                              height: 8,
                              backgroundColor: MODALITY_COLORS[m().id] ?? "#8A867E",
                            }}
                          />
                        )}
                      </Each>
                    </View>

                    {/* Clean Borderless Inline Legend */}
                    <View class="flex-row flex-wrap gap-x-5 gap-y-2 pt-0.5">
                      <Each of={st().modalities}>
                        {(m) => (
                          <View class="flex-row items-center gap-1.5">
                            <View
                              class="rounded-full"
                              style={{
                                width: 8,
                                height: 8,
                                backgroundColor: MODALITY_COLORS[m().id] ?? "#8A867E",
                              }}
                            />
                            <Text class="text-[12px] font-medium text-foreground">
                              {m().label}
                            </Text>
                            <Text class="text-[11.5px] font-mono text-muted-foreground">
                              {formatSpan(m().seconds)}
                            </Text>
                            <Text class="text-[11px] font-mono text-muted-foreground/80">{`${m().pct}%`}</Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>

                  {/* ── 3. TOP SOURCES + 24-HOUR BIO-CLOCK (2 COLUMNS) ─────────── */}
                  <View class="flex-row items-stretch gap-5">
                    {/* Left: Cross-Modal Top Sources */}
                    <View class="flex-1 min-w-0 rounded-xl border border-border/75 bg-card p-5 gap-3.5">
                      <View class="flex-row items-center justify-between">
                        <Text class="text-[14.5px] font-semibold text-foreground">
                          你把时间给了谁
                        </Text>
                        <Text class="text-[11.5px] text-muted-foreground">跨播客 · 书籍 · 专栏 · 博主</Text>
                      </View>
                      <If
                        when={st().topSources.length > 0}
                        else={
                          <Text class="text-[12.5px] text-muted-foreground py-6">
                            开始听节目、读书或阅读文章后，这里会排出最常陪伴你的创作者与书单。
                          </Text>
                        }
                      >
                        <View class="flex-col gap-1.5">
                          <Each of={st().topSources}>
                            {(src, idx) => {
                              const maxSec = () => Math.max(1, st().topSources[0]?.seconds ?? 1);
                              const pct = () => Math.max(6, Math.round((src().seconds / maxSec()) * 100));
                              return (
                                <View
                                  onPress={() => openSource(src())}
                                  role="button"
                                  style={{ cursor: "pointer" }}
                                  class="flex-row items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-muted/50 active:opacity-80"
                                >
                                  <Text class="text-[11.5px] font-mono text-muted-foreground w-4 text-center">
                                    {String(idx() + 1)}
                                  </Text>
                                  <If
                                    when={src().cover}
                                    else={
                                      <View class="w-8 h-8 rounded-lg bg-muted/60 items-center justify-center">
                                        <Ico
                                          icon={
                                            src().kind === "book"
                                              ? BookOpen
                                              : src().kind === "media"
                                                ? Headphones
                                                : src().kind === "social"
                                                  ? MessageCircle
                                                  : Rss
                                          }
                                          size={14}
                                          class={SIP_ACCENT.icon}
                                        />
                                      </View>
                                    }
                                  >
                                    {(cov) => (
                                      <Image
                                        src={cov()}
                                        class="rounded-lg bg-muted"
                                        style={{ width: 32, height: 32 }}
                                      />
                                    )}
                                  </If>
                                  <View class="flex-1 min-w-0 gap-1">
                                    <View class="flex-row items-center gap-1.5">
                                      <Text class="line-clamp-1 text-[13px] font-medium text-foreground shrink">
                                        {src().title}
                                      </Text>
                                      <View class="rounded bg-muted/70 px-1.5 py-0.5">
                                        <Text class="text-[9.5px] text-muted-foreground">
                                          {kindLabel(src().kind)}
                                        </Text>
                                      </View>
                                      <If when={src().badge !== ""}>
                                        <View class="rounded bg-sip-dot/10 px-1.5 py-0.5">
                                          <Text class="text-[9.5px] font-medium text-sip-accent">
                                            {src().badge}
                                          </Text>
                                        </View>
                                      </If>
                                    </View>
                                    <View class="w-full rounded-full bg-muted/70 overflow-hidden" style={{ height: 4 }}>
                                      <View
                                        class="rounded-full"
                                        style={{
                                          width: `${pct()}%`,
                                          height: 4,
                                          backgroundColor: MODALITY_COLORS[src().kind] ?? "#E96F1A",
                                        }}
                                      />
                                    </View>
                                  </View>
                                  <Text class="text-[11.5px] font-mono text-muted-foreground">
                                    {formatSpan(src().seconds)}
                                  </Text>
                                </View>
                              );
                            }}
                          </Each>
                        </View>
                      </If>
                    </View>

                    {/* Right: 24-Hour Learning Bio-Clock Canvas */}
                    <View
                      class="rounded-xl border border-border/75 bg-card p-5 items-center justify-between gap-3"
                      style={{ width: 300, flexShrink: 0 }}
                    >
                      <View class="w-full flex-row items-center justify-between">
                        <Text class="text-[14.5px] font-semibold text-foreground">
                          你的学习生物钟
                        </Text>
                        <Ico icon={Clock} size={14} class="text-muted-foreground" />
                      </View>

                      <BioClockCanvas
                        hours={() => st().clock.hours}
                        peak={() => st().clock.peakHour}
                      />

                      <View class="items-center gap-1">
                        <Text class="text-[16px] font-semibold text-foreground">
                          {personaOf(st().clock.peakHour).name}
                        </Text>
                        <Text class="text-[12px] leading-[18px] text-muted-foreground text-center">
                          {`${personaOf(st().clock.peakHour).line} 最常在 ${st().clock.peakHour}:00–${(st().clock.peakHour + 3) % 24}:00 之间沉浸学习。`}
                        </Text>
                        <If when={st().clock.weekdayAvg > 0 && st().clock.weekendAvg > 0}>
                          <Text class="text-[11.5px] text-muted-foreground text-center pt-0.5">
                            {st().clock.weekendAvg > st().clock.weekdayAvg * 1.15
                              ? `周末平均每天比工作日多学 ${Math.round((st().clock.weekendAvg / st().clock.weekdayAvg - 1) * 100)}%。`
                              : st().clock.weekdayAvg > st().clock.weekendAvg * 1.15
                                ? `工作日平均每天比周末多学 ${Math.round((st().clock.weekdayAvg / st().clock.weekendAvg - 1) * 100)}%，学习是你日常的一部分。`
                                : "工作日和周末的学习节奏非常均衡。"}
                          </Text>
                        </If>
                      </View>
                    </View>
                  </View>

                  {/* ── 4. NARRATIVE DISCOVERIES ("碎片时光里的小发现") ─────────── */}
                  <If when={st().facts.length > 0}>
                    <View class="flex-row flex-wrap gap-3">
                      <Each of={st().facts}>
                        {(f) => (
                          <View
                            class="flex-1 min-w-0 rounded-xl border border-border/75 bg-card p-4 gap-1.5"
                            style={{ minWidth: 200 }}
                          >
                            <View class="flex-row items-center justify-between">
                              <Text class="text-[20px] font-semibold font-mono text-sip-accent">
                                {f().big}
                              </Text>
                              <View class="rounded-md bg-muted/65 px-2 py-0.5">
                                <Text class="text-[10.5px] font-medium text-muted-foreground">
                                  {f().tag}
                                </Text>
                              </View>
                            </View>
                            <Text class="text-[12.5px] leading-[19px] text-muted-foreground">
                              {f().line}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>

                  {/* ── 5. TOPICS + EARS / VOCAB GROWTH (2 COLUMNS) ────────────── */}
                  <View class="flex-row items-stretch gap-5">
                    {/* Left: Topic Landscape */}
                    <View class="flex-1 min-w-0 rounded-xl border border-border/75 bg-card p-5 gap-3.5">
                      <View class="flex-row items-center justify-between">
                        <Text class="text-[14.5px] font-semibold text-foreground">
                          话题版图
                        </Text>
                        <Text class="text-[11.5px] text-muted-foreground">按内容来源归类</Text>
                      </View>
                      <If
                        when={st().topics.length > 0}
                        else={<Text class="text-[12px] text-muted-foreground">暂无足够时长绘制话题分布。</Text>}
                      >
                        <View class="w-full flex-row rounded-full overflow-hidden bg-muted/70" style={{ height: 8 }}>
                          <Each of={st().topics}>
                            {(tp, i) => (
                              <View
                                style={{
                                  width: `${Math.max(2, tp().pct)}%`,
                                  height: 8,
                                  backgroundColor: TOPIC_COLORS[i() % TOPIC_COLORS.length],
                                }}
                              />
                            )}
                          </Each>
                        </View>
                        <View class="flex-col gap-2">
                          <Each of={st().topics}>
                            {(tp, i) => (
                              <View class="flex-row items-center justify-between gap-2">
                                <View class="flex-row items-center gap-2 flex-1 min-w-0">
                                  <View
                                    class="rounded-full"
                                    style={{
                                      width: 8,
                                      height: 8,
                                      backgroundColor: TOPIC_COLORS[i() % TOPIC_COLORS.length],
                                    }}
                                  />
                                  <Text class="line-clamp-1 text-[12.5px] text-foreground">
                                    {tp().name}
                                  </Text>
                                </View>
                                <Text class="text-[11.5px] font-mono text-muted-foreground">
                                  {formatSpan(tp().seconds)}
                                </Text>
                                <Text class="text-[12px] font-mono font-medium text-foreground w-9 text-right">
                                  {`${tp().pct}%`}
                                </Text>
                              </View>
                            )}
                          </Each>
                        </View>
                      </If>
                    </View>

                    {/* Right: Dual-Tab Ears Growth + Vocab Mastery */}
                    <View class="flex-1 min-w-0 rounded-xl border border-border/75 bg-card p-5 gap-3.5">
                      <View class="flex-row items-center justify-between gap-2">
                        <View class="flex-row items-center gap-0.5 rounded-lg bg-muted/70 border border-border/50 p-0.5">
                          <View
                            onPress={() => growthTab.set("ears")}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class={
                              growthTab() === "ears"
                                ? "rounded-md bg-card border border-border/75 px-2.5 py-1 shadow-xs"
                                : "rounded-md border border-transparent px-2.5 py-1 hover:bg-black/[0.03] dark:hover:bg-white/[0.05]"
                            }
                          >
                            <Text
                              class={
                                growthTab() === "ears"
                                  ? "text-[12px] font-medium text-foreground"
                                  : "text-[12px] text-muted-foreground"
                              }
                            >
                              耳朵的成长
                            </Text>
                          </View>
                          <View
                            onPress={() => growthTab.set("vocab")}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class={
                              growthTab() === "vocab"
                                ? "rounded-md bg-card border border-border/75 px-2.5 py-1 shadow-xs"
                                : "rounded-md border border-transparent px-2.5 py-1 hover:bg-black/[0.03] dark:hover:bg-white/[0.05]"
                            }
                          >
                            <Text
                              class={
                                growthTab() === "vocab"
                                  ? "text-[12px] font-medium text-foreground"
                                  : "text-[12px] text-muted-foreground"
                              }
                            >
                              词汇记忆力
                            </Text>
                          </View>
                        </View>
                        <Text class="text-[11px] text-muted-foreground">
                          {growthTab() === "ears" ? "近 12 周无中字比例" : "间隔重复留存"}
                        </Text>
                      </View>

                      <If
                        when={growthTab() === "ears"}
                        else={
                          <View class="flex-col gap-3.5 pt-1">
                            <View class="flex-row gap-2.5">
                              <View class="flex-1 rounded-lg bg-muted/45 p-3 gap-0.5">
                                <View class="flex-row items-center gap-1">
                                  <Ico icon={Flame} size={12} class={SIP_ACCENT.icon} />
                                  <Text class="text-[11px] text-muted-foreground">连续背词</Text>
                                </View>
                                <Text class="text-[19px] font-semibold font-mono text-foreground">
                                  {`${st().vocab.streak} 天`}
                                </Text>
                              </View>
                              <View class="flex-1 rounded-lg bg-muted/45 p-3 gap-0.5">
                                <Text class="text-[11px] text-muted-foreground">近 30 天记住率</Text>
                                <Text class="text-[19px] font-semibold font-mono text-emerald-700 dark:text-emerald-400">
                                  {st().vocab.retention != null ? `${st().vocab.retention}%` : "—"}
                                </Text>
                              </View>
                              <View class="flex-1 rounded-lg bg-muted/45 p-3 gap-0.5">
                                <Text class="text-[11px] text-muted-foreground">近 7 天复习</Text>
                                <Text class="text-[19px] font-semibold font-mono text-foreground">
                                  {`${st().vocab.weekReviews} 次`}
                                </Text>
                              </View>
                            </View>
                            <View class="gap-1.5">
                              <View class="flex-row items-center justify-between">
                                <Text class="text-[12px] text-muted-foreground">
                                  {`已掌握 ${st().vocab.mastered} / ${st().vocab.total} 词`}
                                </Text>
                                <If when={st().vocab.due > 0}>
                                  <View
                                    onPress={() => void selectChannel({ mode: "vocab", label: "生词与闪卡" })}
                                    role="button"
                                    style={{ cursor: "pointer" }}
                                  >
                                    <Text class="text-[12px] font-medium text-sip-accent">
                                      {`${st().vocab.due} 词待复习 →`}
                                    </Text>
                                  </View>
                                </If>
                              </View>
                              <View class="w-full rounded-full bg-muted/70 overflow-hidden" style={{ height: 6 }}>
                                <View
                                  class="rounded-full bg-emerald-600 dark:bg-emerald-500"
                                  style={{
                                    width: `${Math.round((st().vocab.mastered / Math.max(1, st().vocab.total)) * 100)}%`,
                                    height: 6,
                                  }}
                                />
                              </View>
                            </View>
                          </View>
                        }
                      >
                        {() => {
                          const weeks = st().earsWeeks;
                          const activeW = weeks.filter((w) => w.total > 300);
                          if (activeW.length < 2) {
                            return (
                              <View class="py-6 gap-2">
                                <Text class="text-[12.5px] leading-[20px] text-muted-foreground">
                                  多听几周外语节目，这里会画出你不开中文字幕直接听懂的时间比例变化。字幕是拐杖，也是梯子。
                                </Text>
                              </View>
                            );
                          }
                          const share = (w: { total: number; plain: number }) =>
                            w.total > 0 ? w.plain / w.total : 0;
                          const first = share(activeW[0]);
                          const last = share(activeW[activeW.length - 1]);
                          return (
                            <View class="gap-3">
                              <View class="flex-row items-end gap-1.5 pt-2" style={{ height: 112 }}>
                                <Each of={weeks}>
                                  {(w, idx) => {
                                    const pct = Math.max(w().total > 0 ? 8 : 3, Math.round(share(w()) * 100));
                                    return (
                                      <View class="flex-1 items-center gap-1">
                                        <View class="w-full justify-end items-center" style={{ height: 86 }}>
                                          <View
                                            class="w-full rounded-t-md"
                                            style={{
                                              height: Math.round((pct / 100) * 84),
                                              backgroundColor:
                                                w().total > 0 ? "#E96F1A" : "rgba(148,144,138,0.18)",
                                            }}
                                          />
                                        </View>
                                        <Text class="text-[9.5px] font-mono text-muted-foreground">
                                          {idx() % 3 === 0 ? w().label : ""}
                                        </Text>
                                      </View>
                                    );
                                  }}
                                </Each>
                              </View>
                              <Text class="text-[12px] text-muted-foreground">
                                {last > first + 0.05
                                  ? `不开中文字幕听的比例，从 ${Math.round(first * 100)}% 升到了 ${Math.round(last * 100)}%。耳朵在悄悄变好。`
                                  : "柱子表示每周不开中文字幕听外语节目的比例。字幕是拐杖，也是梯子。"}
                              </Text>
                            </View>
                          );
                        }}
                      </If>
                    </View>
                  </View>

                  {/* ── 6. INTERACTIVE 52-WEEK CLICKABLE CONTRIBUTION HEATMAP ──── */}
                  <View class="rounded-xl border border-border/75 bg-card p-5 gap-3.5">
                    <View class="flex-row flex-wrap items-center justify-between gap-2">
                      <View class="flex-col gap-0.5">
                        <Text class="text-[14.5px] font-semibold text-foreground">
                          一年的学习足迹
                        </Text>
                        <Text class="text-[11.5px] text-muted-foreground">
                          每一格是一天，点击任意一天查看当日学习回放
                        </Text>
                      </View>
                      <View class="flex-row items-center gap-1">
                        <Each
                          of={[
                            { id: "all" as const, label: "综合" },
                            { id: "media" as const, label: "音视频" },
                            { id: "read" as const, label: "阅读" },
                            { id: "knowledge" as const, label: "金句与生词" },
                          ]}
                        >
                          {(m) => {
                            const on = () => heatmapMode() === m().id;
                            return (
                              <View
                                onPress={() => heatmapMode.set(m().id)}
                                role="button"
                                style={{ cursor: "pointer" }}
                                class={
                                  on()
                                    ? "rounded-md bg-sip-dot/10 px-2.5 py-1"
                                    : "rounded-md hover:bg-muted/60 px-2.5 py-1"
                                }
                              >
                                <Text
                                  class={
                                    on()
                                      ? "text-[11px] font-medium text-sip-accent"
                                      : "text-[11px] text-muted-foreground"
                                  }
                                >
                                  {m().label}
                                </Text>
                              </View>
                            );
                          }}
                        </Each>
                      </View>
                    </View>

                    {/* 52-Week Grid */}
                    <Scroll horizontal class="w-full" contentClass="flex-col gap-1">
                      <View class="flex-row gap-[3px]">
                        <Each of={heatmapWeeks()}>
                          {(col) => (
                            <View class="flex-col gap-[3px] items-center" style={{ width: 13 }}>
                              <Text class="text-[9px] text-muted-foreground" style={{ height: 12 }}>
                                {col().monthLabel}
                              </Text>
                              <Each of={col().days}>
                                {(day) => {
                                  const lvl = () => heatmapLevel(heatmapValue(day()));
                                  const selected = () => pickedDayKey() === day().day;
                                  return (
                                    <View
                                      onPress={() => {
                                        if (!day().future) {
                                          pickedDayKey.set(selected() ? null : day().day);
                                        }
                                      }}
                                      role={day().future ? undefined : "button"}
                                      accessibilityLabel={
                                        day().future
                                          ? undefined
                                          : `${day().day} ${day().totalSec > 0 ? formatSpan(day().totalSec) : "无学习时长"}`
                                      }
                                      style={{
                                        width: 12,
                                        height: 12,
                                        borderRadius: 3,
                                        cursor: day().future ? "default" : "pointer",
                                        backgroundColor: cellBg(lvl(), day().future),
                                        borderWidth: 1.5,
                                        borderColor: selected()
                                          ? activeThemePalette(colorScheme()).ink
                                          : "transparent",
                                      }}
                                    />
                                  );
                                }}
                              </Each>
                            </View>
                          )}
                        </Each>
                      </View>
                    </Scroll>

                    <View class="flex-row items-center justify-end gap-1.5">
                      <Text class="text-[10.5px] text-muted-foreground">少</Text>
                      <Each of={[0, 1, 2, 3, 4] as const}>
                        {(lvl) => (
                          <View
                            style={{
                              width: 10,
                              height: 10,
                              borderRadius: 2.5,
                              backgroundColor: cellBg(lvl(), false),
                            }}
                          />
                        )}
                      </Each>
                      <Text class="text-[10.5px] text-muted-foreground">多</Text>
                    </View>

                    {/* Clickable Day Replay Panel */}
                    <If when={pickedDay()}>
                      {(d) => (
                        <View
                          testID="stats-day-replay"
                          class="rounded-xl bg-muted/45 border border-border/60 p-4 gap-2.5"
                        >
                          <View class="flex-row items-center justify-between">
                            <Text class="text-[13px] font-semibold text-foreground">
                              {`${d().day} · 当日学习回放`}
                            </Text>
                            <Text class="text-[12px] font-mono text-sip-accent">
                              {d().totalSec > 0 ? `累计 ${formatSpan(d().totalSec)}` : "轻量浏览日"}
                            </Text>
                          </View>
                          <View class="flex-row flex-wrap gap-2">
                            <If when={d().mediaSec > 0}>
                              <Text class="text-[11.5px] text-muted-foreground">
                                {`音视频 ${formatSpan(d().mediaSec)}`}
                              </Text>
                            </If>
                            <If when={d().bookSec > 0}>
                              <Text class="text-[11.5px] text-muted-foreground">
                                {`· 电子书 ${formatSpan(d().bookSec)}`}
                              </Text>
                            </If>
                            <If when={d().articlesRead > 0}>
                              <Text class="text-[11.5px] text-muted-foreground">
                                {`· 文章 ${d().articlesRead} 篇`}
                              </Text>
                            </If>
                            <If when={d().socialRead > 0}>
                              <Text class="text-[11.5px] text-muted-foreground">
                                {`· 动态 ${d().socialRead} 条`}
                              </Text>
                            </If>
                            <If when={d().highlights > 0}>
                              <Text class="text-[11.5px] text-muted-foreground">
                                {`· 金句 ${d().highlights} 条`}
                              </Text>
                            </If>
                            <If when={d().vocabReviews > 0 || d().vocabAdded > 0}>
                              <Text class="text-[11.5px] text-muted-foreground">
                                {`· 复习 ${d().vocabReviews} 次 / 新词 ${d().vocabAdded} 个`}
                              </Text>
                            </If>
                          </View>
                          <If when={d().items.length > 0}>
                            <View class="flex-row flex-wrap gap-1.5 pt-0.5">
                              <Each of={d().items}>
                                {(it) => (
                                  <View class="rounded-lg border border-border/65 bg-card px-2.5 py-1 flex-row items-center gap-1">
                                    <Text class="text-[10px] font-medium text-sip-accent">
                                      {kindLabel(it().kind)}
                                    </Text>
                                    <Text class="text-[11.5px] text-foreground">
                                      {it().title}
                                    </Text>
                                  </View>
                                )}
                              </Each>
                            </View>
                          </If>
                          <If when={d().vocabWords.length > 0}>
                            <View class="flex-row flex-wrap items-center gap-1.5">
                              <Ico icon={GraduationCap} size={12} class="text-muted-foreground" />
                              <Each of={d().vocabWords.slice(0, 12)}>
                                {(w) => (
                                  <View
                                    onPress={() => void selectChannel({ mode: "vocab", label: "生词与闪卡" })}
                                    role="button"
                                    style={{ cursor: "pointer" }}
                                    class="rounded-md bg-emerald-500/10 px-2 py-0.5 hover:bg-emerald-500/15"
                                  >
                                    <Text class="text-[11px] font-mono text-emerald-700 dark:text-emerald-300">
                                      {w()}
                                    </Text>
                                  </View>
                                )}
                              </Each>
                            </View>
                          </If>
                        </View>
                      )}
                    </If>
                  </View>

                  {/* ── 7. AI CROSS-MODAL LEARNING PORTRAIT (Zero Sparkles!) ──── */}
                  <View class="rounded-xl border border-border/75 bg-card p-5 gap-3">
                    <View class="flex-row items-center justify-between gap-2">
                      <View class="flex-row items-center gap-2">
                        <Ico icon={Feather} size={15} class={SIP_ACCENT.icon} />
                        <Text class="text-[14.5px] font-semibold text-foreground">
                          AI 跨模态学习画像
                        </Text>
                      </View>
                      <If when={Boolean(portraitText()) && !portraitBusy()}>
                        <SipButton
                          label="重新生成"
                          icon={RefreshCw}
                          size="xs"
                          variant="ghost"
                          onPress={() => void runPortrait()}
                        />
                      </If>
                    </View>

                    <If
                      when={Boolean(portraitStream() || portraitText())}
                      else={
                        <View class="flex-row flex-wrap items-center justify-between gap-3">
                          <Text class="flex-1 text-[12.5px] leading-[20px] text-muted-foreground">
                            结合你在播客、书籍、文章、动态、金句与生词本里的真实记录，生成一段专属的书房学习画像。仅在你点击下方按钮时发送汇总摘要给已配置的 AI 模型。
                          </Text>
                          <SipButton
                            testID="stats-generate-portrait-btn"
                            label="生成我的学习画像"
                            loadingLabel="正在细读你的记录…"
                            icon={Feather}
                            variant="primary"
                            size="sm"
                            loading={portraitBusy}
                            onPress={() => void runPortrait()}
                          />
                        </View>
                      }
                    >
                      <View class="rounded-xl bg-muted/45 border border-border/60 p-4 gap-2">
                        <If when={portraitBusy()}>
                          <View class="flex-row items-center gap-2">
                            <SipSpinner size={12} color={SIP_ACCENT.mark} />
                            <Text class="text-[11.5px] text-sip-accent">
                              正在撰写跨模态学习画像…
                            </Text>
                          </View>
                        </If>
                        <Text
                          class="text-[14px] leading-[24px] text-foreground"
                          style={{ fontFamily: activeFontFamily() }}
                        >
                          {portraitStream() || portraitText()}
                        </Text>
                      </View>
                    </If>

                    <If when={portraitError() !== ""}>
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="text-[12px] text-rose-600 dark:text-rose-400 flex-1">
                          {portraitError()}
                        </Text>
                        <SipButton
                          label="去配置模型"
                          size="xs"
                          variant="secondary"
                          onPress={() => openSettingsPage("ai")}
                        />
                      </View>
                    </If>
                  </View>

                  <Text class="text-[11.5px] text-muted-foreground text-center">
                    音视频只统计真实播放时间（拖动进度条不算），电子书与阅读按实际停留记录；全部原始数据仅保存在这台电脑。
                  </Text>
                </View>
              </If>
            )}
          </If>
        </View>
      </Scroll>
    </View>
  );
}
