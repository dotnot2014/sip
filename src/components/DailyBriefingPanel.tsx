/**
 * [INPUT]: briefingSession 持有速览反馈。classifyAiError 识别需要重新登录的模型。 briefingSession 提供当期简报、读写状态与返回位置。音视频状态来自各自的 store。
 * [OUTPUT]: 只请求打开原文。阅读器确认成功后记录行为。只在精编失败或漏译时显示恢复操作。 DailyBriefingPanel 显示期次、播报与分组已读篇数。过期请求由会话丢弃。
 * [POS]: ForYouView 首屏。精读交给 BriefingSpread，速览交给 BriefingQuickSection。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, effect, Scroll, type ScrollRef, signal, Text, View } from "nsh";
import { openAiProviderSettings, openDiscoverPage, sipSettings } from "../store/appStore";
import {
  briefingAudioExportDone,
  briefingAudioExporting,
  briefingAudioExportStage,
  currentBriefingSegment,
  exportBriefingAudio,
  isBriefingAudioPlaying,
  toggleBriefingAudio,
} from "../store/briefingAudio";
import {
  briefingVideoByDate,
  briefingVideoJobsByDate,
  formatShortDuration,
  getPrimaryVariantForDate,
  loadBriefingVideoContext,
  openBriefingVideoSetup,
  openBriefingVideoStudio,
  videoStageShortLabel,
} from "../store/briefingVideo";
import type { BriefingDeepItem, BriefingQuickItem } from "../types";
import { resolveFontFamily } from "../utils/fonts";
import { t } from "../utils/i18n";
import { classifyAiError } from "../utils/aiErrorAction";
import { SIP_ACCENT } from "../utils/tokens";
import type { BriefingSession } from "../store/briefingSession";
import { BriefingSpread } from "./BriefingSpread";
import { BriefingQuickSection } from "./BriefingQuickSection";
import { BriefingVideoSetupDialog } from "./BriefingVideoSetupDialog";
import { BriefingVideoStudioDialog } from "./BriefingVideoStudioDialog";
import { FirstTouchShowcase } from "./FirstTouchShowcase";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Download,
  Ico,
  Play,
  RefreshCw,
  Square,
  Volume2,
} from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipEmptyState } from "./SipEmptyState";
import { SipTooltip } from "./SipTooltip";

import type { ForYouReadingTarget as BriefingOpenTarget } from "../store/navigation";
export type { BriefingOpenTarget };

interface DailyBriefingPanelProps {
  session: BriefingSession;
  onOpenArticleInPlace: (target: BriefingOpenTarget) => void;
}

export function DailyBriefingPanel(props: DailyBriefingPanelProps) {
  const session = props.session;
  const { issue: briefing, briefMode, unreadOnly, expandedIds } = session;
  const auth = computed(() => session.isArchive() ? null : classifyAiError(briefing()?.aiError));
  const hasMissing = computed(() => (briefing()?.missingTranslations ?? 0) > 0);
  const restoreY = session.position();
  let scroll: ScrollRef | null = null;
  let restoreFrame: number | undefined;
  let restoring = restoreY > 0;
  function attachScroll(ref: ScrollRef) {
    scroll = ref;
    if (!restoring) return;
    restoreFrame = requestAnimationFrame(() => {
      scroll?.scrollTo({y: restoreY, animated:false});
      restoring = false;
    });
  }
  cleanup(() => { if (restoreFrame !== undefined) cancelAnimationFrame(restoreFrame); });
  const hiddenImages = signal<Record<string, boolean>>({});
  let lastBriefingDate = "";
  effect(() => {
    const d = briefing()?.date ?? "";
    if (d && d !== lastBriefingDate) {
      if (lastBriefingDate && scroll) scroll.scrollTo({y:0,animated:false});
      lastBriefingDate = d;
    }
  });

  const isSpeakingBriefing = isBriefingAudioPlaying;
  const isItemCurrentlySpoken = (articleId: string) =>
    currentBriefingSegment()?.articleId === articleId;

  function toggleAudioBriefing() {
    toggleBriefingAudio(briefing());
  }

  const videoJobForDate = computed(() => {
    const d = briefing()?.date;
    if (!d) return null;
    const j = briefingVideoJobsByDate()[d];
    return j?.status === "running" ? j : null;
  });

  const primaryVideoVariant = computed(() => {
    const d = briefing()?.date;
    if (!d) return null;
    // Touch reactive signal so UI updates immediately when state loads
    void briefingVideoByDate()[d];
    return getPrimaryVariantForDate(d);
  });

  let lastVideoCtxKey = "";
  effect(() => {
    const cur = briefing();
    if (!cur?.date) return;
    const key = `${cur.date}|${cur.generatedByAi ? "1" : "0"}`;
    if (key === lastVideoCtxKey) return;
    lastVideoCtxKey = key;
    void loadBriefingVideoContext(cur);
  });

  // Past-issue archive navigation
  const availableDates = computed(() => briefing()?.availableDates ?? []);
  const currentDateIndex = computed(() => {
    const curDate = briefing()?.date ?? "";
    const list = availableDates();
    return list.indexOf(curDate);
  });
  const prevIssueDate = computed(() => {
    const idx = currentDateIndex();
    return idx > 0 ? availableDates()[idx - 1] : null;
  });
  const nextIssueDate = computed(() => {
    const idx = currentDateIndex();
    const list = availableDates();
    return idx >= 0 && idx < list.length - 1 ? list[idx + 1] : null;
  });

  function visibleImage(url?: string | null): string | null {
    const clean = url?.trim() ?? "";
    if (!clean || !(clean.startsWith("http://") || clean.startsWith("https://"))) return null;
    if (hiddenImages()[clean]) return null;
    return clean;
  }

  function hideImage(url: string) {
    if (hiddenImages()[url]) return;
    hiddenImages.update((m) => ({ ...m, [url]: true }));
  }

  function handleThumbLoad(
    url: string,
    e: { size?: { width?: number; height?: number } },
    minW = 64,
    minH = 48,
  ) {
    const w = e?.size?.width ?? 0;
    const h = e?.size?.height ?? 0;
    if (w > 0 && h > 0 && (w < minW || h < minH)) {
      hideImage(url);
    }
  }

  const serifFamily = computed(() => resolveFontFamily(sipSettings().fontFamily || "wenkai"));
  const deepReads = computed(() => briefing()?.deepReads ?? []);
  const briefs = computed(() => briefing()?.briefs ?? []);
  const hotNews = computed(() => briefing()?.hotNews ?? []);
  const deepDoneCount = computed(() => deepReads().filter((d) => d.isRead).length);
  const briefDoneCount = computed(() => briefs().filter((b) => b.isRead).length);
  const totalMinutes = computed(() => {
    const deepMins = deepReads().reduce((sum, d) => sum + (d.minutes || 6), 0);
    return deepMins + (briefs().length > 0 ? 3 : 0);
  });

  const allCompleted = computed(() => {
    const dr = deepReads();
    const br = briefs();
    return (dr.length > 0 || br.length > 0) && deepDoneCount() === dr.length && briefDoneCount() === br.length;
  });

  function openDeepArticle(item: BriefingDeepItem) {
    props.onOpenArticleInPlace({
      kind: "deep",
      id: item.id,
      title: item.title,
      badge: item.tag || item.slotNote || "必精读",
    });
  }

  function openBriefArticle(item: BriefingQuickItem) {
    props.onOpenArticleInPlace({
      kind: "brief",
      id: item.id,
      title: item.headline,
      badge: item.group || "速览展开",
    });
  }

  function markAllBriefsRead() {
    const next = briefs().some(b => !b.isRead);
    void session.mark(briefs(),next,next ? "本期速览已全部标为已读" : "已恢复本期速览为未读");
  }

  const customTitle = computed(() => {
    const title = briefing()?.headline?.trim() || "";
    if (!title || title.startsWith("多源通讯交叉聚焦：") || ["今日海外通讯与深度脉络", "本期精选", "本期速览"].includes(title)) return "";
    return title;
  });
  const intro = computed(() => {
    const subhead = briefing()?.subhead?.trim() || "";
    return !subhead || subhead.startsWith("交叉汇总 ") || /^\d+ (个来源|篇精读|条速览)/.test(subhead) ? "" : subhead;
  });

  return (
    <View class="flex-1 min-h-0">
    <Scroll testID="briefing-scroll" ref={attachScroll} smoothWheel class="flex-1"
      onScroll={e=>{ if (!restoring) session.rememberPosition(e.offset.y); }}
      contentStyle={{ paddingHorizontal: 24, paddingVertical: 20, gap: 20 }}>
      <View class="w-full gap-5 self-center" style={{ maxWidth: 1100 }}>
        {/* Loading State */}
        <If when={session.loading() && !deepReads().length && !briefs().length}>
          <View class="py-20 items-center justify-center gap-3">
            <SipSpinner size={24} />
            <Text style={{ fontFamily: serifFamily() }} class="text-[14px] font-medium text-foreground">
              {t("briefing.building")}
            </Text>
            <Text class="text-[12px] text-muted-foreground">
              {t("briefing.buildingHint")}
            </Text>
          </View>
        </If>

        <If when={!session.loading() && !!session.error()}>
          <View class="py-16 items-center gap-4">
            <Text class="text-[17px] font-semibold text-foreground">{t("briefing.edError")}</Text>
            <View testID="briefing-retry" role="button" accessibilityLabel={t("briefing.retry")}
              onPress={() => void session.load()} class="rounded-lg bg-primary px-4 py-2 hover:opacity-90 active:opacity-75" style={{cursor:"pointer"}}>
              <Text class="text-[13px] font-medium text-primary-foreground">{t("briefing.retry")}</Text>
            </View>
          </View>
        </If>

        {/* Empty State */}
        <If when={!session.loading() && !session.error() && (!briefing() || (deepReads().length === 0 && briefs().length === 0))}>
          <FirstTouchShowcase
            onToggleAudioBriefing={toggleAudioBriefing}
            isSpeakingBriefing={isSpeakingBriefing}
            hasBriefingContent={() => false}
          />
          <SipEmptyState
            kind="compass"
            title={t("briefing.emptyTitle")}
            hint={t("briefing.emptyHint")}
            primaryAction={{ label:t("nav.discover"),testID:"briefing-discover",onPress:()=>openDiscoverPage() }}
            secondaryAction={{ label:t("briefing.retry"),testID:"briefing-reload",onPress:()=>void session.load() }}
          />
        </If>

        {/* Loaded Magazine Issue */}
        <If when={Boolean(briefing()) && (deepReads().length > 0 || briefs().length > 0)}>
          {/* Compact Left-Aligned Print Masthead with Double Rule + Live 2px Progress */}
          <View class="gap-3">
            <View class="flex-row items-center justify-between flex-wrap gap-2">
              <View class="flex-row items-center gap-2">
                <View class="flex-row items-center gap-1">
                  <If when={availableDates().length > 1}>
                    <View
                      onPress={() => {
                        const prev = prevIssueDate();
                        if (prev) void session.load(false,prev);
                      }}
                      role="button"
                      testID="briefing-prev"
                      accessibilityState={{disabled: !prevIssueDate()}}
                      accessibilityLabel={t("briefing.prevIssue")}
                      tooltip={<SipTooltip label={prevIssueDate() ? `查看前一期 (${prevIssueDate()})` : "已是最早一期"} />}
                      style={{ height:30,width:28,justifyContent:"center",alignItems:"center",cursor: prevIssueDate() ? "pointer" : "default" }}
                      class={prevIssueDate() ? "rounded p-0.5 hover:bg-secondary active:opacity-75" : "rounded p-0.5 opacity-30"}
                    >
                      <Ico icon={ChevronLeft} size={16} class="text-muted-foreground" />
                    </View>
                  </If>
                  <Text testID="briefing-date" class="text-[19px] font-semibold text-foreground">
                    {briefing()!.date.replace(/-/g,".")}  {briefing()!.weekday}
                  </Text>
                  <If when={availableDates().length > 1}>
                    <View
                      onPress={() => {
                        const next = nextIssueDate();
                        if (next) void session.load(false,next);
                      }}
                      role="button"
                      testID="briefing-next"
                      accessibilityState={{disabled: !nextIssueDate()}}
                      accessibilityLabel={t("briefing.nextIssue")}
                      tooltip={<SipTooltip label={nextIssueDate() ? `查看下一期 (${nextIssueDate()})` : "已是最新一期"} />}
                      style={{ height:30,width:28,justifyContent:"center",alignItems:"center",cursor: nextIssueDate() ? "pointer" : "default" }}
                      class={nextIssueDate() ? "rounded p-0.5 hover:bg-secondary active:opacity-75" : "rounded p-0.5 opacity-30"}
                    >
                      <Ico icon={ChevronRight} size={16} class="text-muted-foreground" />
                    </View>
                  </If>
                </View>
                <Text class="text-[11px] text-muted-foreground">·</Text>
                <Text class="text-[12.5px] text-muted-foreground">
                  {t("briefing.issueNo", { n: briefing()!.issueNumber })}
                </Text>
                <If when={(briefing()?.newsletterCount ?? 0)>0}>
                  <Text class="text-[12px] text-muted-foreground">·  {t("briefing.fromSources",{n:briefing()?.newsletterCount ?? 0})}</Text>
                </If>
              </View>

              <View class="flex-row flex-wrap items-center gap-2">
                <If when={Boolean(session.upgrading() || session.loading())}>
                  <View class="flex-row items-center gap-1.5 rounded-lg bg-secondary px-2.5 py-1.5">
                    <SipSpinner size={11} />
                    <Text class="text-[12.5px] text-foreground">{t(session.loading() ? "briefing.edLoading" : "briefing.aiCurating")}</Text>
                  </View>
                </If>
                <View
                  testID="briefing-listen"
                  onPress={toggleAudioBriefing}
                  role="button"
                  accessibilityLabel={isSpeakingBriefing() ? t("briefing.stopBriefing") : t("briefing.listenBriefing")}
                  tooltip={<SipTooltip label={() => (isSpeakingBriefing() ? t("briefing.stopBriefing") : t("briefing.listenBriefing"))} />}
                  style={{ cursor:"pointer",height:30,minWidth:30 }}
                  class={
                    isSpeakingBriefing()
                      ? "flex-row items-center gap-1.5 rounded-lg bg-sip-dot/15 px-2.5 py-1.5 active:opacity-75"
                      : "flex-row items-center gap-1.5 rounded-lg bg-secondary px-2.5 py-1.5 hover:bg-muted active:opacity-75"
                  }
                >
                  <Ico
                    icon={isSpeakingBriefing() ? Square : Volume2}
                    size={14}
                    class={isSpeakingBriefing() ? SIP_ACCENT.text : "text-foreground/80"}
                  />
                  <Text class={isSpeakingBriefing() ? `text-[12.5px] font-medium ${SIP_ACCENT.text}` : "text-[12.5px] font-medium text-foreground/85"}>
                    {isSpeakingBriefing() ? t("briefing.stopBriefing") : t("briefing.listenBriefing")}
                  </Text>
                </View>
                <View
                  testID="briefing-masthead-download"
                  onPress={() => void exportBriefingAudio(briefing())}
                  role="button"
                  accessibilityLabel={
                    briefingAudioExporting()
                      ? "取消下载完整早报音频"
                      : briefingAudioExportDone()
                        ? "已保存至下载文件夹"
                        : "下载完整早报音频"
                  }
                  tooltip={
                    <SipTooltip
                      label={() =>
                        briefingAudioExporting()
                          ? "正在生成完整音频，点击取消"
                          : briefingAudioExportDone()
                            ? "已保存至「下载」文件夹"
                            : "下载完整早报音频（含章节与响度均衡）"
                      }
                    />
                  }
                  style={{ cursor:"pointer",height:30,minWidth:30 }}
                  class={
                    briefingAudioExporting()
                      ? "flex-row items-center gap-1.5 rounded-lg bg-secondary px-2.5 py-1.5 hover:bg-muted active:opacity-75"
                      : briefingAudioExportDone()
                        ? "flex-row items-center gap-1 rounded-lg bg-secondary px-2.5 py-1.5 active:opacity-75"
                        : "flex-row items-center justify-center rounded-lg bg-secondary px-2 py-1.5 hover:bg-muted active:opacity-75"
                  }
                >
                  <If
                    when={briefingAudioExporting()}
                    else={
                      <If
                        when={briefingAudioExportDone()}
                        else={<Ico icon={Download} size={14} class="text-foreground/80" />}
                      >
                        <Ico icon={Check} size={14} class="text-emerald-600 dark:text-emerald-400" />
                        <Text class="text-[12.5px] font-medium text-emerald-600 dark:text-emerald-400">
                          已保存
                        </Text>
                      </If>
                    }
                  >
                    <SipSpinner size={11} />
                    <Text class="text-[12.5px] font-medium text-foreground/85">
                      {briefingAudioExportStage() || "合成中…"}
                    </Text>
                  </If>
                </View>
                <View
                  testID="briefing-masthead-video"
                  onPress={() => {
                    if (videoJobForDate()) {
                      openBriefingVideoSetup(null);
                      return;
                    }
                    const ready = primaryVideoVariant();
                    if (ready) {
                      openBriefingVideoStudio(ready.key);
                      return;
                    }
                    openBriefingVideoSetup(null);
                  }}
                  role="button"
                  accessibilityLabel={
                    videoJobForDate()
                      ? "查看视频早报制片进度"
                      : primaryVideoVariant()
                        ? "打开本期视频早报放映室"
                        : "生成本期视频早报"
                  }
                  tooltip={
                    <SipTooltip
                      label={() =>
                        videoJobForDate()
                          ? `${videoJobForDate()!.message} · 点击查看详情`
                          : primaryVideoVariant()
                            ? "打开放映室：调分镜、导 MP4 或复制文案"
                            : "生成今日细品视频早报"
                      }
                    />
                  }
                  style={{ cursor:"pointer",height:30,minWidth:30 }}
                  class={
                    primaryVideoVariant() && !videoJobForDate()
                      ? "flex-row items-center gap-1.5 rounded-lg bg-sip-dot/15 px-2.5 py-1.5 active:opacity-75"
                      : "flex-row items-center gap-1.5 rounded-lg bg-secondary px-2.5 py-1.5 hover:bg-muted active:opacity-75"
                  }
                >
                  <If
                    when={Boolean(videoJobForDate())}
                    else={
                      <If
                        when={Boolean(primaryVideoVariant())}
                        else={
                          <>
                            <Ico icon={Clapperboard} size={14} class="text-foreground/80" />
                            <Text class="text-[12.5px] font-medium text-foreground/85">
                              {t("briefing.videoBrief")}
                            </Text>
                          </>
                        }
                      >
                        <Ico icon={Play} size={11} class={SIP_ACCENT.text} />
                        <Text class={`text-[12.5px] font-medium ${SIP_ACCENT.text}`}>
                          {`本期视频 · ${formatShortDuration(primaryVideoVariant()!.durationSec)}`}
                        </Text>
                      </If>
                    }
                  >
                    <SipSpinner size={11} />
                    <Text class="text-[12.5px] font-medium text-foreground/85">
                      {`${videoStageShortLabel(videoJobForDate()?.stage)} ${Math.round((videoJobForDate()?.progress ?? 0.08) * 100)}%`}
                    </Text>
                  </If>
                </View>
                <If when={Boolean(primaryVideoVariant()) && !Boolean(videoJobForDate())}>
                  <View
                    testID="briefing-masthead-video-regen"
                    onPress={() => openBriefingVideoSetup(null)}
                    role="button"
                    accessibilityLabel="重新生成本期视频"
                    tooltip={<SipTooltip label="重新生成本期视频" />}
                    style={{ cursor:"pointer",height:30,minWidth:30 }}
                    class="flex-row items-center justify-center rounded-lg bg-secondary p-1 hover:bg-muted active:opacity-75"
                  >
                    <Ico icon={RefreshCw} size={11} class="text-foreground/80" />
                  </View>
                </If>
              </View>
            </View>
            <If when={!session.loading() && !session.upgrading() && (hasMissing() || !!auth())}>
              <View class="flex-row items-center flex-wrap gap-3">
                <If when={!!auth()}>
                  <View testID="briefing-ai-settings" role="button"
                    accessibilityLabel={t(auth()?.kind === "relogin" ? "briefing.relogin" : "briefing.checkModel")}
                    onPress={() => openAiProviderSettings(auth()?.providerId, auth()?.subTab)}
                    class="flex-row items-center rounded-md hover:bg-secondary active:opacity-75"
                    style={{ minHeight:28,cursor:"pointer" }}>
                    <Text class="text-[12.5px] text-muted-foreground">
                      {t(auth()?.kind === "relogin" ? "briefing.signInExpired" : "briefing.offlineEdition")}
                    </Text>
                    <Text class="text-[12.5px] font-medium ml-2 text-primary">
                      {t(auth()?.kind === "relogin" ? "briefing.relogin" : "briefing.checkModel")}
                    </Text>
                  </View>
                </If>
                <If when={hasMissing()}>
                  <View testID="briefing-translate" role="button"
                    accessibilityLabel={t(session.translating() ? "briefing.translating" : "briefing.translateMissing")}
                    accessibilityState={{disabled:session.translating()}}
                    onPress={() => void session.translateMissing()}
                    style={{minHeight:28,cursor:session.translating()?"default":"pointer"}}
                    class="flex-row items-center gap-1.5 rounded-md hover:bg-secondary active:opacity-75">
                    <If when={session.translating()}><SipSpinner size={11} /></If>
                    <Text class="text-[12.5px] font-medium text-primary">
                      {t(session.translating() ? "briefing.translating" : "briefing.translateMissing")}
                    </Text>
                  </View>
                </If>
              </View>
            </If>
            <If when={!!customTitle()}>
              <View class="gap-2">
                <Text testID="briefing-headline" style={{fontFamily:serifFamily()}} class="text-[26px] leading-[36px] font-semibold text-foreground">{customTitle()}</Text>
                <If when={!!intro()}>
                  <Text class="text-[14px] leading-[22px] text-muted-foreground">{intro()}</Text>
                </If>
              </View>
            </If>
            <View style={{ height: 1 }} class="w-full bg-border" />
          </View>

          <View class="gap-3">
            <View class="flex-row items-center justify-between gap-3 flex-wrap">
              <View class="flex-row items-center gap-2.5">
                <If when={deepReads().length>0}>
                  <Text class="text-[17px] font-semibold text-foreground">{t("briefing.deepSection")}</Text>
                </If>
                <Text class="text-[12.5px] text-muted-foreground">
                  {deepDoneCount() === deepReads().length && deepReads().length ? t("briefing.allRead")
                    : t("briefing.approxMinutes", {n:totalMinutes()})}
                </Text>
              </View>
              <Text testID="briefing-progress" class="text-[12px] text-muted-foreground">
                {t("briefing.progressSummary", {
                  deepDone:deepDoneCount(),deepTotal:deepReads().length,
                  briefDone:briefDoneCount(),briefTotal:briefs().length,
                })}
              </Text>
            </View>
            <If when={deepReads().length>0}>
              <BriefingSpread items={deepReads} serif={serifFamily} playing={isItemCurrentlySpoken}
                canReplace={()=>!session.isArchive()} replacing={session.replacing} writing={session.writing}
                image={visibleImage} reject={hideImage} open={openDeepArticle}
                toggle={item=>void session.mark([item],!item.isRead)}
                replace={session.replace} video={id=>openBriefingVideoSetup(id)}/>
            </If>
          </View>

          <FirstTouchShowcase compact
            onToggleAudioBriefing={toggleAudioBriefing}
            isSpeakingBriefing={isSpeakingBriefing}
            hasBriefingContent={()=>true}
          />

          {/* Section 02: 速览摘要（精致圆角 2 列杂志短波 / 极简目录切换） */}
          <If when={briefs().length > 0}>
            <BriefingQuickSection
              groups={session.groups}
              totalCount={() => briefs().length}
              doneCount={briefDoneCount}
              mode={briefMode}
              onModeChange={(next) => {
                briefMode.set(next);
                if (next === "scan") expandedIds.set({});
              }}
              unreadOnly={unreadOnly}
              onToggleUnreadOnly={() => unreadOnly.update((v) => !v)}
              expandedIds={expandedIds}
              onToggleExpand={(id) => expandedIds.update((m) => ({ ...m, [id]: !m[id] }))}
              preference={id=>session.preferences().get(id)}
              writing={session.writing}
              busy={()=>briefs().some(b=>session.writing(b.id))}
              serifFamily={serifFamily}
              visibleImage={visibleImage}
              onImageLoad={(url, e) => handleThumbLoad(url, e, 64, 48)}
              onImageError={hideImage}
              onOpenBrief={(item) => void openBriefArticle(item)}
              onToggleRead={item=>void session.mark([item],!item.isRead)}
              onPrefer={(item, action) => void session.prefer(item, action)}
              onMarkAllRead={() => void markAllBriefsRead()}
            />
          </If>

          {/* Section 03: 24 小时热点快讯（一句话一条，点击直达阅读详情） */}
          <If when={hotNews().length > 0}>
            <View class="gap-3 pt-1">
              <View class="flex-row items-baseline justify-between gap-3">
                <View class="flex-row items-baseline gap-2.5">
                  <Text class="text-[17px] font-semibold text-foreground">24 小时热点</Text>
                  <Text class="text-[12px] text-muted-foreground">{hotNews().length} 条快讯</Text>
                </View>
              </View>

              <View class="rounded-2xl border border-border bg-card overflow-hidden">
                <Each of={hotNews()}>
                  {(item, idx) => (
                    <View
                      onPress={() =>
                        props.onOpenArticleInPlace({
                          kind: "hot",
                          id: item().id,
                          title: item().headline,
                          badge: "24 小时热点",
                        })
                      }
                      role="button"
                      accessibilityLabel={`阅读热点：${item().headline}`}
                      style={{ cursor: "pointer" }}
                      class={
                        idx() > 0
                          ? "flex-row items-center gap-3 px-4 py-3 border-t border-border/70 hover:bg-secondary/45 active:opacity-80"
                          : "flex-row items-center gap-3 px-4 py-3 hover:bg-secondary/45 active:opacity-80"
                      }
                    >
                      <View
                        style={{ width: 5, height: 5, borderRadius: 99, flexShrink: 0 }}
                        class="bg-sip-dot/70"
                      />
                      <Text class="flex-1 text-[13.5px] leading-[20px] text-foreground line-clamp-1">
                        {item().headline}
                      </Text>
                      <Text class="text-[11.5px] text-muted-foreground" style={{ flexShrink: 0 }}>
                        {item().sourceName}
                      </Text>
                      <Ico icon={ChevronRight} size={16} class="text-muted-foreground/70" />
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </If>

          {/* Completion Ritual Banner */}
          <If when={allCompleted()}>
            <View class="rounded-2xl border border-border bg-card p-6 items-center gap-1.5">
              <Text class={`text-[10px] font-mono tracking-widest ${SIP_ACCENT.text}`}>
                ISSUE NO.{String(briefing()!.issueNumber).padStart(2, "0")} · FINISHED
              </Text>
              <Text style={{ fontFamily: serifFamily() }} class="text-[17px] font-semibold text-foreground">
                今日细品已全部阅毕
              </Text>
              <Text class="text-[12px] text-muted-foreground">
                剩下的时间属于你。明天会自动为你备好下一期。
              </Text>
            </View>
          </If>
        </If>
      </View>
    </Scroll>
    <BriefingVideoSetupDialog briefing={briefing} />
    <BriefingVideoStudioDialog
      briefing={briefing}
      onOpenArticleInPlace={props.onOpenArticleInPlace}
    />
    </View>
  );
}
