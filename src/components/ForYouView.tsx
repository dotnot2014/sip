/**
 * [INPUT]: briefingSession 提供期次、进度和偏移。SIP_ACCENT 提供品牌橙。depends on nsh primitives (computed, effect, signal, Text, View), appStore, aiMemory, DailyBriefingPanel, ArticleReader, PreviewDrawer, Icons, SipButton, SipTooltip
 * [OUTPUT]: 正文成功打开后再更新简报进度。exports ForYouView 纯粹的「今日细品」每日简报视图（含阅读记忆、重新编排与原位阅读器；原「更多推荐」已迁入「学习助理」对话流）
 * [POS]: Full-width daily magazine view mounted in SipShell when activeChannel().mode === "recommend"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SIP_ACCENT } from "../utils/tokens";
import { computed, effect, signal, Text, View } from "nsh";
import { createBriefingSession } from "../store/briefingSession";
import {
  activeArticle,
  activeChannel,
  activeForYouReadingTarget,
  clearReaderReturnStack,
  escapeDismissTick,
  openRecommendationDetail,
  sidebarVisible,
} from "../store/appStore";
import { getAiMemoryMarkdown, openAiMemoryModal } from "../store/aiMemory";
import { recordRecommendationOpen } from "../store/recommendation";
import type { DiscoverPreviewTarget } from "../types";
import { t } from "../utils/i18n";
import { SIP_LAYOUT } from "../utils/tokens";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Feather,
  Ico,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Sun,
} from "./Icons";
import { ArticleReader } from "./ArticleReader";
import { DailyBriefingPanel, type BriefingOpenTarget } from "./DailyBriefingPanel";
import { PreviewDrawer } from "./PreviewDrawer";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";

export function ForYouView() {
  const session = createBriefingSession();
  const { issue: briefing, loading: briefingLoading, load: loadBriefing } = session;
  const readingTarget = activeForYouReadingTarget;
  const previewTarget = signal<DiscoverPreviewTarget | null>(null);

  let lastForYouEsc = escapeDismissTick();
  effect(() => {
    const tick = escapeDismissTick();
    if (tick !== lastForYouEsc) {
      lastForYouEsc = tick;
      if (previewTarget()) {
        previewTarget.set(null);
      } else if (readingTarget()) {
        readingTarget.set(null);
        clearReaderReturnStack();
      }
    }
  });

  let lastMode = "";
  effect(() => {
    const mode = activeChannel().mode;
    if (mode === "recommend") {
      if (mode !== lastMode || !briefing()) {
        lastMode = mode;
        void loadBriefing(false);
      }
    } else {
      lastMode = mode;
      readingTarget.set(null);
    }
  });

  const readingNavList = computed(() => {
    const target = readingTarget();
    if (!target) return [];
    const fixed = session.readingOrder();
    return fixed.some((item) => item.id === target.id && item.kind === target.kind)
      ? fixed
      : session.order(target);
  });

  const readingNavIndex = computed(() => {
    const target = readingTarget();
    if (!target) return -1;
    return readingNavList().findIndex((item) => item.id === target.id && item.kind === target.kind);
  });

  const canAdvance = computed(() => {
    const idx = readingNavIndex();
    return idx >= 0 && idx < readingNavList().length - 1;
  });

  async function openBriefingTargetInPlace(target: BriefingOpenTarget) {
    const initial = briefing();
    session.keepIssue();
    if (!readingTarget()) session.readingOrder.set(session.order(target));
    readingTarget.set(target);
    if (!(await openRecommendationDetail(target.id, "briefing"))) return;
    const latest = briefing();
    if (!initial || !latest || latest.date !== initial.date || readingTarget()?.id !== target.id) return;
    const article = activeArticle();
    if (!article || article.id !== target.id || readingTarget()?.kind !== target.kind) return;
    recordRecommendationOpen({
      kind: "article",
      id: article.id,
      sourceId: article.sourceId,
      title: article.title || target.title,
      summary: article.summary,
    });
    if (target.kind === "hot") return;
    const items = target.kind === "deep" ? latest.deepReads : latest.briefs;
    const item = items.find((d) => d.id === target.id);
    if (item && !item.isRead) void session.mark([item], true);
  }

  function stepBriefingReader(delta: -1 | 1) {
    const list = readingNavList();
    const idx = readingNavIndex();
    if (idx < 0) return;
    const next = list[idx + delta];
    if (next) {
      void openBriefingTargetInPlace(next);
    }
  }

  return (
    <If
      when={!previewTarget()}
      else={
        <PreviewDrawer
          target={() => previewTarget()!}
          onBack={() => previewTarget.set(null)}
        />
      }
    >
      <If
        when={!readingTarget()}
        else={
          <View testID="briefing-inline-reader" class="flex-1 bg-background flex-col overflow-hidden">
            <View
              desktop={{ windowDrag: true }}
              class="flex-row items-center justify-between px-4 border-b border-border bg-background"
              style={{
                height: SIP_LAYOUT.TOP_BAR_H,
                paddingLeft: sidebarVisible() ? 16 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
              }}
            >
              <View class="flex-row items-center gap-2 min-w-0 flex-1">
                <View
                  onPress={() => sidebarVisible.update((v) => !v)}
                  role="button"
                  accessibilityLabel={sidebarVisible() ? "收起边栏" : "展开边栏"}
                  tooltip={<SipTooltip label={() => (sidebarVisible() ? "收起边栏" : "展开边栏")} />}
                  style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
                  class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
                >
                  <Ico
                    icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
                    size={15}
                    class="text-muted-foreground"
                  />
                </View>

                <View
                  testID="briefing-reader-back-btn"
                  onPress={() => {
                    readingTarget.set(null);
                    clearReaderReturnStack();
                  }}
                  role="button"
                  accessibilityLabel="返回今日细品"
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-1.5 rounded-lg px-2.5 py-1.5 hover:bg-secondary active:opacity-75"
                >
                  <Ico icon={ArrowLeft} size={14} class="text-foreground" />
                  <Text class="text-[13px] font-medium text-foreground">返回今日细品</Text>
                </View>

                <Text class="text-[12px] text-border">|</Text>

                <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                  <View class="rounded-md bg-secondary px-2 py-0.5">
                    <Text class="text-[11px] font-medium text-secondary-foreground">
                      {readingNavIndex() < 0
                        ? readingTarget()?.badge
                        : readingTarget()?.kind === "deep"
                          ? `必精读 ${readingNavIndex() + 1} / ${readingNavList().length}`
                          : readingTarget()?.kind === "hot"
                            ? `24 小时热点 ${readingNavIndex() + 1} / ${readingNavList().length}`
                            : `速览 ${readingNavIndex() + 1} / ${readingNavList().length}`}
                    </Text>
                  </View>
                </View>
              </View>

              <View class="flex-row items-center gap-1.5">
                <View
                  testID="briefing-previous-article"
                  accessibilityState={{ disabled: readingNavIndex() <= 0 }}
                  onPress={() => stepBriefingReader(-1)}
                  role="button"
                  accessibilityLabel="上一篇"
                  style={{ cursor: readingNavIndex() > 0 ? "pointer" : "default" }}
                  class={
                    readingNavIndex() > 0
                      ? "flex-row items-center gap-1 rounded-lg border border-border px-2.5 py-1 hover:bg-secondary active:opacity-75"
                      : "flex-row items-center gap-1 rounded-lg border border-border px-2.5 py-1 opacity-40"
                  }
                >
                  <Ico icon={ChevronLeft} size={13} class="text-foreground" />
                  <Text class="text-[11.5px] text-foreground">上一篇</Text>
                </View>
                <View
                  testID="briefing-next-article"
                  accessibilityState={{ disabled: !canAdvance() }}
                  onPress={() => stepBriefingReader(1)}
                  role="button"
                  accessibilityLabel="下一篇"
                  style={{ cursor: canAdvance() ? "pointer" : "default" }}
                  class={
                    canAdvance()
                      ? "flex-row items-center gap-1 rounded-lg border border-border px-2.5 py-1 hover:bg-secondary active:opacity-75"
                      : "flex-row items-center gap-1 rounded-lg border border-border px-2.5 py-1 opacity-40"
                  }
                >
                  <Text class="text-[11.5px] text-foreground">下一篇</Text>
                  <Ico icon={ChevronRight} size={13} class="text-foreground" />
                </View>
              </View>
            </View>

            <View class="flex-1 min-h-0">
              <ArticleReader hideSidebarToggle />
            </View>
          </View>
        }
      >
        <View testID="for-you-view" class="flex-1 bg-background flex-col overflow-hidden">
          <View
            desktop={{ windowDrag: true }}
            class="flex-row items-center justify-between px-6 border-b border-border bg-background"
            style={{
              height: SIP_LAYOUT.TOP_BAR_H,
              paddingLeft: sidebarVisible() ? 24 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
            }}
          >
            <View class="flex-row items-center gap-2.5">
              <View
                onPress={() => sidebarVisible.update((v) => !v)}
                role="button"
                accessibilityLabel={sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar")}
                tooltip={<SipTooltip label={() => (sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar"))} />}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
                class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
              >
                <Ico
                  icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
                  size={15}
                  class="text-muted-foreground"
                />
              </View>
              <Ico icon={Sun} size={15} class={SIP_ACCENT.icon} />
              <Text class="text-[14.5px] font-semibold text-foreground">
                {t("foryou.title")}
              </Text>
            </View>

            <View class="flex-row items-center gap-2">
              <SipButton
                testID="for-you-memory-btn"
                label={() => (getAiMemoryMarkdown() ? t("foryou.readingMemoryEnabled") : t("foryou.readingMemory"))}
                size="sm"
                icon={Feather}
                variant="ghost"
                tooltip={() => t("foryou.readingMemoryTooltip")}
                onPress={() => openAiMemoryModal()}
              />
              <SipButton
                testID="daily-briefing-refresh-btn"
                label={() => t(session.isArchive() ? "briefing.today" : "foryou.regenerate")}
                loadingLabel={t("foryou.regenerating")}
                size="sm"
                loading={() => briefingLoading()}
                icon={RefreshCw}
                variant="secondary"
                tooltip={() => t(session.isArchive() ? "briefing.today" : "foryou.regenerateTooltip")}
                onPress={() => void loadBriefing(!session.isArchive(), null)}
              />
            </View>
          </View>

          <DailyBriefingPanel
            session={session}
            onOpenArticleInPlace={(t) => void openBriefingTargetInPlace(t)}
          />
        </View>
      </If>
    </If>
  );
}
