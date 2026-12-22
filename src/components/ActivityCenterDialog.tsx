/**
 * [INPUT]: desktopFiles 提供本机路径或文件操作文案。depends on nsh primitives (Each, effect, Image, Scroll, signal, Text, View), sipApi, activity store (activityCenterOpen, activityCenterTab, activityHistoryLoading, clearTaskActivities, cleanDeliverableTitle, closeActivityCenter, dismissActivityEntry, formatActivityMessage, isDeliverableActivity, mergedActivities, openActivityOutputs, rescanActivityHistory), notify from appStore, SipDialog, SipButton, SipEmptyState, SipArt (SipSpinner), SipTooltip, Icons, formatDuration/formatRelativeTime, tokens (SIP_ACCENT)
 * [OUTPUT]: 下载进度条在阶段切换时保留行高。exports ActivityCenterDialog dual-tab「生成产出 / 后台任务」center with deliverable thumbnails, one-click MP4/image save to Downloads, kit/Finder reveal, cleaned error messages, single-item error dismiss, and Trash2 icon + custom SipDialog confirmation for clearing background task logs without touching deliverables
 * [POS]: Global outputs & background task center mounted in SipShell and opened from Sidebar footer or Cmd+K
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { desktopFiles } from "../utils/desktopFiles";
import { effect, Image, Scroll, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import {
  activityCenterOpen,
  activityCenterTab,
  activityHistoryLoading,
  cleanDeliverableTitle,
  clearTaskActivities,
  closeActivityCenter,
  dismissActivityEntry,
  formatActivityMessage,
  isDeliverableActivity,
  mergedActivities,
  openActivityOutputs,
  rescanActivityHistory,
  type ActivityEntry,
  type ActivityTabId,
} from "../store/activity";
import { notify, openAiProviderSettings } from "../store/appStore";
import { classifyAiError } from "../utils/aiErrorAction";
import { formatDuration, formatRelativeTime } from "../utils/format";
import { SIP_ACCENT } from "../utils/tokens";
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Download,
  ExternalLink,
  FolderOpen,
  Ico,
  ImageIcon,
  Layers,
  RefreshCw,
  Square,
  Trash2,
  X,
} from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { SipEmptyState } from "./SipEmptyState";
import { SipTooltip } from "./SipTooltip";

const DEFAULT_HISTORY_LIMIT = 3;

type OutputFilterId = "all" | "video" | "image";

function statusLabel(status: ActivityEntry["status"]): string {
  if (status === "running") return "进行中";
  if (status === "error") return "需要处理";
  return "已完成";
}

function formatFileSize(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function isVideoDeliverable(item: ActivityEntry): boolean {
  if (item.kind === "video") return true;
  if (item.artifactPath && /\.mp4$/i.test(item.artifactPath)) return true;
  return false;
}

function isImageDeliverable(item: ActivityEntry): boolean {
  if (isVideoDeliverable(item)) return false;
  if (item.kind === "ai") return true;
  if (item.artifactPath && /\.(png|jpe?g|webp)$/i.test(item.artifactPath)) return true;
  return false;
}

function DeliverableRowCard(props: { item: () => ActivityEntry }) {
  const item = props.item;
  const isRunning = () => item().status === "running";
  const isError = () => item().status === "error";
  const isVideo = () => isVideoDeliverable(item());
  const missingFile = () => item().fileExists === false;
  const exporting = signal(false);
  const exportedPath = signal<string | null>(null);

  const pct = () =>
    typeof item().progress === "number"
      ? Math.max(0, Math.min(100, Math.round(item().progress! * 100)))
      : null;

  const displayTitle = () => cleanDeliverableTitle(item().title, item().kind);
  const timeHint = () => (isRunning() ? "" : formatRelativeTime(item().updatedAt));

  const metaSummary = () => {
    const cur = item();
    const parts: string[] = [isVideo() ? "讲解视频" : "AI 图解"];
    if (cur.aspectRatio) parts.push(cur.aspectRatio);
    const sz = formatFileSize(cur.fileSizeBytes);
    if (sz) parts.push(sz);
    if (cur.fileExists === false) {
      parts.push("源文件已移动或删除");
    } else if (parts.length === 1 && cur.message) {
      parts.push(cur.message);
    }
    return parts.join(" · ");
  };

  async function handleExport() {
    const cur = item();
    if (!cur.artifactPath || exporting() || cur.fileExists === false) return;
    exporting.set(true);
    try {
      const res = await sipApi.exportActivityArtifact({
        path: cur.artifactPath,
        title: cleanDeliverableTitle(cur.title, cur.kind),
      });
      exportedPath.set(res.path);
      notify(`已保存到下载文件夹：${res.path}`);
    } catch (e) {
      notify(`保存失败：${String(e).replace(/^Error:\s*/, "")}`, "error");
    } finally {
      exporting.set(false);
    }
  }

  async function handleOpenExported() {
    const p = exportedPath();
    if (!p) return;
    try {
      await sipApi.revealChatVideo(p);
    } catch (e) {
      notify(`无法打开文件位置：${String(e).replace(/^Error:\s*/, "")}`, "error");
    }
  }

  // Running or Error state inside 生成产出
  return (
    <If
      when={!isRunning() && !isError()}
      else={<ActivityRowCard item={item} />}
    >
      <View
        testID={`deliverable-card-${item().id}`}
        class="rounded-xl border border-border bg-card/65 px-3 py-2.5 flex-row items-center gap-3"
      >
        {/* Thumbnail */}
        <View
          class={`rounded-lg overflow-hidden bg-muted border border-border/70 shrink-0 relative items-center justify-center ${
            isVideo() ? "w-[96px] h-[64px]" : "w-[64px] h-[64px]"
          }`}
        >
          <If
            when={Boolean(item().previewUrl) && !missingFile()}
            else={
              <Ico
                icon={isVideo() ? Clapperboard : ImageIcon}
                size={18}
                class="text-muted-foreground/60"
              />
            }
          >
            <Image
              src={item().previewUrl!}
              class="w-full h-full object-cover"
            />
          </If>
          <If when={isVideo() && Boolean(item().durationSec && item().durationSec! > 0)}>
            <View
              class="px-1.5 py-0.5 rounded bg-black/70"
              style={{ position: "absolute", bottom: 4, right: 4 }}
            >
              <Text class="text-[10px] font-mono text-white leading-[12px]">
                {formatDuration(item().durationSec)}
              </Text>
            </View>
          </If>
        </View>

        {/* Info + actions */}
        <View class="flex-1 min-w-0 gap-1">
          <View class="flex-row items-center gap-2">
            <Text class="text-[12.5px] font-medium text-foreground flex-1 line-clamp-1">
              {displayTitle()}
            </Text>
            <If when={Boolean(timeHint())}>
              <Text class="text-[11px] text-muted-foreground/75 shrink-0">
                {timeHint()}
              </Text>
            </If>
          </View>

          <Text
            class={`text-[11px] leading-[15px] line-clamp-1 ${
              missingFile() ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"
            }`}
          >
            {metaSummary()}
          </Text>

          <View class="flex-row items-center justify-end gap-1.5 pt-1">
            <If when={Boolean(item().onOpen)}>
              <SipButton
                label="原对话"
                icon={ExternalLink}
                variant="ghost"
                size="xs"
                onPress={() => {
                  closeActivityCenter();
                  item().onOpen?.();
                }}
              />
            </If>
            <If when={Boolean(item().onRevealKit)}>
              <SipButton
                label="资料包"
                icon={Layers}
                variant="ghost"
                size="xs"
                tooltip="打开发布资料包（文案与封面）"
                onPress={() => item().onRevealKit?.()}
              />
            </If>
            <If when={Boolean(item().onReveal) && !missingFile()}>
              <View
                role="button"
                accessibilityLabel={`${desktopFiles.reveal}源文件`}
                tooltip={<SipTooltip label={`${desktopFiles.reveal}源文件`} placement="top" align="end" />}
                onPress={() => item().onReveal?.()}
                style={{ width: 26, height: 24, cursor: "pointer", flexShrink: 0 }}
                class="rounded-lg border border-border/70 bg-background hover:bg-accent active:opacity-70 items-center justify-center"
              >
                <Ico icon={FolderOpen} size={12} class="text-muted-foreground" />
              </View>
            </If>
            <If when={Boolean(item().artifactPath)}>
              <SipButton
                testID="deliverable-export-btn"
                label={isVideo() ? "另存为 MP4" : "保存图片"}
                icon={Download}
                variant={exportedPath() ? "success" : "accent"}
                size="xs"
                loading={exporting}
                loadingLabel="保存中…"
                done={() => Boolean(exportedPath())}
                doneLabel="已保存到下载"
                disabled={missingFile}
                tooltip={() => (exportedPath() ? "在下载文件夹中定位已保存的文件" : "")}
                onPress={() => {
                  if (exportedPath()) {
                    void handleOpenExported();
                    return;
                  }
                  void handleExport();
                }}
              />
            </If>
          </View>
        </View>
      </View>
    </If>
  );
}

function ActivityRowCard(props: { item: () => ActivityEntry; compact?: boolean }) {
  const item = props.item;
  const isRunning = () => item().status === "running";
  const isError = () => item().status === "error";
  const hasReveal = () => Boolean(item().onReveal && !isRunning() && !isError());
  const pct = () =>
    typeof item().progress === "number"
      ? Math.max(0, Math.min(100, item().kind === "media-download" ? Math.floor(item().progress! * 100 + 1e-8) : Math.round(item().progress! * 100)))
      : null;
  const timeHint = () => {
    if (isRunning()) return "";
    return formatRelativeTime(item().updatedAt);
  };
  const displayMessage = () => formatActivityMessage(item());

  return (
    <View
      testID={`activity-row-${item().id}`}
      class={`rounded-xl border border-border px-3.5 ${
        props.compact ? "py-2 bg-card/60 gap-1" : "py-2.5 bg-background gap-1.5"
      }`}
    >
      <View class="flex-row items-center gap-2">
        <If
          when={isRunning()}
          else={
            <View
              class={`w-2 h-2 rounded-full shrink-0 ${
                isError() ? "bg-red-500" : "bg-emerald-500"
              }`}
            />
          }
        >
          <SipSpinner size={12} color={SIP_ACCENT.mark} trackColor="rgba(233, 111, 26, 0.22)" />
        </If>
        <Text class="text-[12.5px] font-medium text-foreground flex-1 line-clamp-1">
          {item().title}
        </Text>
        <If when={Boolean(timeHint())}>
          <Text class="text-[11px] text-muted-foreground/75 shrink-0">{timeHint()}</Text>
        </If>
        <Text
          class={`text-[11px] font-medium shrink-0 ${
            isError()
              ? "text-red-600 dark:text-red-400"
              : isRunning()
                ? SIP_ACCENT.text
                : "text-muted-foreground"
          }`}
        >
          {pct() !== null && isRunning() ? (pct() === 0 && item().kind === "media-download" ? "<1%" : `${pct()}%`) : statusLabel(item().status)}
        </Text>
        <If when={isError()}>
          <View
            testID="activity-dismiss-btn"
            role="button"
            accessibilityLabel="忽略此条错误"
            tooltip={<SipTooltip label="忽略此条错误" placement="top" align="end" />}
            onPress={() => dismissActivityEntry(item())}
            style={{ width: 22, height: 22, cursor: "pointer", flexShrink: 0 }}
            class="rounded-md border border-transparent hover:bg-accent active:opacity-70 items-center justify-center"
          >
            <Ico icon={X} size={12} class="text-muted-foreground" />
          </View>
        </If>
      </View>
      <Text class="text-[11.5px] leading-[17px] text-muted-foreground line-clamp-2">
        {displayMessage()}
      </Text>
      <If when={isRunning() && (pct() !== null || item().kind === "media-download")}>
        <View class="h-1 rounded-full bg-border overflow-hidden mt-0.5" style={{ opacity: pct() === null ? 0 : 1 }}>
          <View
            class="h-full rounded-full bg-sip-dot"
            style={{ width: `${item().kind === "media-download" ? (item().progress ?? 0) * 100 : Math.max(4, pct() ?? 4)}%` }}
          />
        </View>
      </If>
      <If
        when={Boolean(
          item().onOpen ||
            item().onReveal ||
            item().onRetry ||
            item().onCancel ||
            (isError() && classifyAiError(item().message))
        )}
      >
        <View class="flex-row items-center justify-end gap-1.5 pt-1">
          <If when={Boolean(item().onCancel && isRunning())}>
            <SipButton
              label="停止"
              icon={Square}
              variant="danger"
              size="xs"
              onPress={() => item().onCancel?.()}
            />
          </If>
          <If when={isError() ? classifyAiError(item().message) : null}>
            {(g) => (
              <SipButton
                label={g().label}
                icon={ExternalLink}
                variant="accent"
                size="xs"
                onPress={() => {
                  const guidance = g();
                  closeActivityCenter();
                  openAiProviderSettings(guidance.providerId, guidance.subTab);
                }}
              />
            )}
          </If>
          <If when={Boolean(item().onRetry && isError())}>
            <SipButton
              label="重试"
              icon={RefreshCw}
              variant="secondary"
              size="xs"
              onPress={() => item().onRetry?.()}
            />
          </If>
          <If when={Boolean(item().onOpen)}>
            <SipButton
              label={item().openLabel ?? (isRunning() ? "查看进度" : "前往查看")}
              icon={ExternalLink}
              variant={hasReveal() ? "ghost" : "accent"}
              size="xs"
              onPress={() => {
                closeActivityCenter();
                item().onOpen?.();
              }}
            />
          </If>
          <If when={hasReveal()}>
            <SipButton
              label={item().revealLabel ?? "打开文件夹"}
              icon={FolderOpen}
              variant="accent"
              size="xs"
              onPress={() => item().onReveal?.()}
            />
          </If>
        </View>
      </If>
    </View>
  );
}

export function ActivityCenterDialog() {
  const showAllHistory = signal(false);
  const outputFilter = signal<OutputFilterId>("all");
  const clearConfirmOpen = signal(false);

  effect(() => {
    if (!activityCenterOpen()) {
      showAllHistory.set(false);
      outputFilter.set("all");
      clearConfirmOpen.set(false);
    }
  });

  const activeTab = () => activityCenterTab();

  const outputItems = () => mergedActivities().filter(isDeliverableActivity);
  const taskItems = () => mergedActivities().filter((it) => !isDeliverableActivity(it));

  const hasVideoOutputs = () => outputItems().some(isVideoDeliverable);
  const hasImageOutputs = () => outputItems().some(isImageDeliverable);
  const showOutputFilter = () => hasVideoOutputs() && hasImageOutputs();

  const filteredOutputs = () => {
    const f = showOutputFilter() ? outputFilter() : "all";
    if (f === "video") return outputItems().filter(isVideoDeliverable);
    if (f === "image") return outputItems().filter(isImageDeliverable);
    return outputItems();
  };

  const outputRunning = () => outputItems().some((it) => it.status === "running");
  const taskRunning = () => taskItems().some((it) => it.status === "running");

  const readyOutputCount = () => outputItems().filter((it) => it.status === "done").length;
  const activeTaskItems = () =>
    taskItems().filter((it) => it.status === "running" || it.status === "error");
  const completedTaskItems = () => taskItems().filter((it) => it.status === "done");
  const taskErrorCount = () => taskItems().filter((it) => it.status === "error").length;

  const visibleCompletedTasks = () =>
    showAllHistory()
      ? completedTaskItems()
      : completedTaskItems().slice(0, DEFAULT_HISTORY_LIMIT);
  const hiddenHistoryCount = () =>
    Math.max(0, completedTaskItems().length - DEFAULT_HISTORY_LIMIT);

  const clearableTaskCount = () => taskItems().filter((it) => it.status !== "running").length;
  const hasClearableTasks = () => clearableTaskCount() > 0;

  const dynamicSubtitle = () => {
    const parts: string[] = [];
    const runningTotal = mergedActivities().filter((it) => it.status === "running").length;
    const ready = readyOutputCount();
    const errs = mergedActivities().filter((it) => it.status === "error").length;
    if (runningTotal > 0) parts.push(`${runningTotal} 项进行中`);
    if (ready > 0) parts.push(`${ready} 项产出可保存`);
    if (errs > 0) parts.push(`${errs} 项待处理`);
    return parts.length > 0 ? parts.join(" · ") : "暂无进行中的后台任务";
  };

  const tabs: { id: ActivityTabId; label: string }[] = [
    { id: "outputs", label: "生成产出" },
    { id: "tasks", label: "后台任务" },
  ];

  const outputFilterOptions: { id: OutputFilterId; label: string }[] = [
    { id: "all", label: "全部" },
    { id: "video", label: "视频" },
    { id: "image", label: "图片" },
  ];

  return (
    <>
      <SipDialog
        open={activityCenterOpen}
        dismissOnEscape={() => !clearConfirmOpen()}
        dismissOnBackdrop={() => !clearConfirmOpen()}
        onClose={() => {
          if (clearConfirmOpen()) {
            clearConfirmOpen.set(false);
            return;
          }
          closeActivityCenter();
        }}
        title="生成产出与任务"
        subtitle={dynamicSubtitle}
        titleIcon={Clapperboard}
        size="lg"
        bodyClass="p-0"
        testID="activity-center-dialog"
        footerLeft={
          <If
            when={activeTab() === "outputs"}
            else={
              <Text class="text-[11px] text-muted-foreground/80">
                报错可单条忽略，清空记录不会删除本地文件
              </Text>
            }
          >
            <SipButton
              label="打开产出文件夹"
              icon={FolderOpen}
              variant="ghost"
              size="xs"
              onPress={() => {
                const f = showOutputFilter() ? outputFilter() : "all";
                void openActivityOutputs(f);
              }}
            />
          </If>
        }
        footerRight={
          <SipButton
            label="关闭"
            variant="ghost"
            size="sm"
            onPress={closeActivityCenter}
          />
        }
      >
        {/* Dual-tab bar + context actions */}
        <View class="px-5 pt-3.5 pb-2.5 border-b border-border/70 flex-row items-center justify-between gap-2">
          <View class="flex-row items-center rounded-xl border border-border bg-muted p-1 gap-1">
            <Each of={tabs}>
              {(tab) => {
                const isSelected = () => activeTab() === tab().id;
                const isOut = () => tab().id === "outputs";
                const running = () => (isOut() ? outputRunning() : taskRunning());
                const count = () => (isOut() ? outputItems().length : taskItems().length);
                const errCount = () =>
                  isOut()
                    ? outputItems().filter((it) => it.status === "error").length
                    : taskErrorCount();
                return (
                  <View
                    testID={`activity-tab-${tab().id}`}
                    role="button"
                    onPress={() => activityCenterTab.set(tab().id)}
                    style={{ cursor: "pointer" }}
                    class={
                      isSelected()
                        ? "flex-row items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 active:opacity-80"
                        : "flex-row items-center gap-1.5 rounded-lg border border-transparent px-3 py-1.5 hover:bg-accent active:opacity-80"
                    }
                  >
                    <If
                      when={running()}
                      else={
                        <Ico
                          icon={isOut() ? Clapperboard : Activity}
                          size={12.5}
                          class={isSelected() ? "text-foreground" : "text-muted-foreground"}
                        />
                      }
                    >
                      <SipSpinner
                        size={11}
                        color={SIP_ACCENT.mark}
                        trackColor="rgba(233, 111, 26, 0.22)"
                      />
                    </If>
                    <Text
                      class={
                        isSelected()
                          ? "text-[12.5px] font-medium text-foreground"
                          : "text-[12.5px] text-muted-foreground"
                      }
                    >
                      {tab().label}
                    </Text>
                    <If when={errCount() > 0}>
                      <View class="rounded-full bg-red-500/15 px-1.5 py-0.5">
                        <Text class="text-[10px] font-mono text-red-600 dark:text-red-400">
                          {String(errCount())}
                        </Text>
                      </View>
                    </If>
                    <If when={errCount() === 0 && count() > 0}>
                      <View class="rounded-full bg-secondary px-1.5 py-0.5">
                        <Text class="text-[10px] font-mono text-muted-foreground">
                          {String(count())}
                        </Text>
                      </View>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>

          <View class="flex-row items-center gap-1.5 shrink-0">
            <If when={activeTab() === "outputs"}>
              <If when={showOutputFilter()}>
                <View class="flex-row items-center rounded-lg border border-border bg-muted/70 p-0.5 gap-0.5">
                  <Each of={outputFilterOptions}>
                    {(opt) => {
                      const active = () => outputFilter() === opt().id;
                      return (
                        <View
                          testID={`activity-output-filter-${opt().id}`}
                          role="button"
                          onPress={() => outputFilter.set(opt().id)}
                          style={{ cursor: "pointer" }}
                          class={
                            active()
                              ? "rounded-md bg-card px-2 py-0.5 border border-border/80"
                              : "rounded-md px-2 py-0.5 border border-transparent hover:bg-accent"
                          }
                        >
                          <Text
                            class={
                              active()
                                ? "text-[11px] font-medium text-foreground"
                                : "text-[11px] text-muted-foreground"
                            }
                          >
                            {opt().label}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </If>
              <View
                testID="activity-rescan-btn"
                role="button"
                accessibilityLabel="重新扫描本地产出"
                tooltip={<SipTooltip label="重新扫描本地产出" placement="top" align="end" />}
                onPress={() => {
                  if (activityHistoryLoading()) return;
                  void rescanActivityHistory();
                }}
                style={{ width: 28, height: 28, cursor: activityHistoryLoading() ? "default" : "pointer", flexShrink: 0 }}
                class="rounded-lg border border-transparent hover:bg-accent active:opacity-70 items-center justify-center"
              >
                <If
                  when={activityHistoryLoading()}
                  else={<Ico icon={RefreshCw} size={13} class="text-muted-foreground" />}
                >
                  <SipSpinner
                    size={12}
                    color={SIP_ACCENT.mark}
                    trackColor="rgba(128,128,128,0.22)"
                  />
                </If>
              </View>
            </If>

            <If when={activeTab() === "tasks" && hasClearableTasks()}>
              <View
                testID="activity-clear-tasks-btn"
                role="button"
                accessibilityLabel="清空后台任务记录"
                tooltip={<SipTooltip label="清空后台任务记录" placement="top" align="end" />}
                onPress={() => clearConfirmOpen.set(true)}
                style={{ width: 28, height: 28, cursor: "pointer", flexShrink: 0 }}
                class="rounded-lg border border-transparent hover:bg-accent active:opacity-70 items-center justify-center"
              >
                <Ico icon={Trash2} size={13.5} class="text-muted-foreground" />
              </View>
            </If>
          </View>
        </View>

        {/* Tab 1: 生成产出 */}
        <If when={activeTab() === "outputs"}>
          <If
            when={filteredOutputs().length > 0}
            else={
              <View class="py-8 px-5">
                <SipEmptyState
                  kind="inbox"
                  compact
                  title="暂无生成产出"
                  hint="AI 生成的讲解视频与图解会保存在这里"
                />
              </View>
            }
          >
            <Scroll class="max-h-[440px]" contentClass="p-4 gap-2.5">
              <Each of={filteredOutputs()} key={(it) => it.id}>
                {(item) => <DeliverableRowCard item={item} />}
              </Each>
            </Scroll>
          </If>
        </If>

        {/* Tab 2: 后台任务 */}
        <If when={activeTab() === "tasks"}>
          <If
            when={taskItems().length > 0}
            else={
              <View class="py-8 px-5">
                <SipEmptyState
                  kind="inbox"
                  compact
                  title="暂无后台任务"
                  hint="转写、翻译、同步与剪藏进度会显示在这里"
                />
              </View>
            }
          >
            <Scroll class="max-h-[440px]" contentClass="p-4 gap-3">
              <If when={activeTaskItems().length > 0}>
                <View class="gap-2">
                  <View class="flex-row items-center justify-between px-0.5">
                    <Text class="text-[11px] font-medium text-muted-foreground">
                      {`进行中与待处理 · ${activeTaskItems().length}`}
                    </Text>
                  </View>
                  <Each of={activeTaskItems()} key={(it) => it.id}>
                    {(item) => <ActivityRowCard item={item} />}
                  </Each>
                </View>
              </If>

              <If when={completedTaskItems().length > 0}>
                <View class="gap-2">
                  <View class="flex-row items-center justify-between px-0.5">
                    <Text class="text-[11px] font-medium text-muted-foreground">
                      {showAllHistory()
                        ? `全部历史记录 · ${completedTaskItems().length}`
                        : `近期完成 · ${completedTaskItems().length}`}
                    </Text>
                    <If when={!showAllHistory() && hiddenHistoryCount() > 0}>
                      <Text class="text-[11px] text-muted-foreground/75">
                        {`仅显示最近 ${DEFAULT_HISTORY_LIMIT} 条`}
                      </Text>
                    </If>
                  </View>
                  <Each of={visibleCompletedTasks()} key={(it) => it.id}>
                    {(item) => <ActivityRowCard item={item} compact />}
                  </Each>
                  <If when={hiddenHistoryCount() > 0}>
                    <View
                      testID="activity-history-toggle"
                      role="button"
                      onPress={() => showAllHistory.update((v) => !v)}
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center justify-center gap-1.5 rounded-xl border border-border/80 bg-card/40 hover:bg-accent/60 active:opacity-75 py-2 px-3"
                    >
                      <Ico
                        icon={showAllHistory() ? ChevronUp : ChevronDown}
                        size={13}
                        class="text-muted-foreground"
                      />
                      <Text class="text-[12px] font-medium text-muted-foreground">
                        {showAllHistory()
                          ? "收起更早历史"
                          : `查看更多历史（还有 ${hiddenHistoryCount()} 条）`}
                      </Text>
                    </View>
                  </If>
                </View>
              </If>
            </Scroll>
          </If>
        </If>
      </SipDialog>

      <If when={clearConfirmOpen()}>
        <SipDialog
          open={clearConfirmOpen}
          onClose={() => clearConfirmOpen.set(false)}
          title="清空后台任务记录"
          subtitle="仅清除记录列表，不会删除本地文件"
          titleIcon={Trash2}
          size="sm"
          role="alertdialog"
          testID="activity-clear-confirm-dialog"
          bodyClass="px-5 py-4"
          footerLeft={
            <SipButton
              label="取消"
              variant="ghost"
              size="sm"
              onPress={() => clearConfirmOpen.set(false)}
            />
          }
          footerRight={
            <SipButton
              testID="activity-clear-confirm-btn"
              label="确认清空"
              icon={Trash2}
              variant="danger"
              size="sm"
              onPress={() => {
                showAllHistory.set(false);
                clearConfirmOpen.set(false);
                clearTaskActivities();
                notify("已清空后台任务记录");
              }}
            />
          }
        >
          <Text class="text-[12.5px] leading-[19px] text-muted-foreground">
            {`确定要清空当前 ${clearableTaskCount()} 条已结束和报错的转写、翻译与同步记录吗？「生成产出」中的视频与图片记录会完整保留。`}
          </Text>
        </SipDialog>
      </If>
    </>
  );
}
