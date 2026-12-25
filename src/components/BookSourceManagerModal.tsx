/**
 * [INPUT]: bookStore (bookSources, bookSourceSummary, sourceManagerOpen, pendingSourceImport, openDiscoverNetSources, reloadBookSources), sipApi, Picker, SipDialog, SipButton, Icons
 * [OUTPUT]: exports BookSourceManagerModal — two-state progressive-disclosure network book source manager with 1-step direct import, beginner guide, plain-Chinese filters, latency sorting, and native verification flow
 * [POS]: Modal dialog launched from Bookshelf import menu, Discover net-sources tab, or dropped `.json` book source manifest
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Picker, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import {
  bookSources,
  bookSourceSummary,
  openDiscoverNetSources,
  pendingSourceImport,
  sourceManagerOpen,
} from "../store/bookStore";
import type { LegadoSourceItem } from "../types";
import { isNetBookSourcesEnabled } from "../utils/labs";
import {
  AlertCircle,
  ChevronRight,
  ExternalLink,
  FolderOpen,
  Ico,
  RefreshCw,
  Trash2,
} from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

type SimpleFilter = "all" | "usable" | "verify" | "broken";

export function BookSourceManagerModal() {
  const filter = signal<SimpleFilter>("all");
  const keyword = signal("");
  const urlInput = signal("");
  const importingUrl = signal(false);
  const importingFile = signal(false);
  const importingPending = signal(false);
  const inlineStatus = signal("");
  const checkingAll = signal(false);
  const checkingOneUrl = signal<string | null>(null);
  const clearingBroken = signal(false);
  const verifyingSource = signal<LegadoSourceItem | null>(null);
  const verifyBusy = signal(false);

  const usableCount = computed(
    () => bookSourceSummary().fast + bookSourceSummary().stable
  );

  const visibleSources = computed(() => {
    const f = filter();
    const q = keyword().trim().toLowerCase();
    let list = [...bookSources()];
    if (f === "usable") {
      list = list.filter((s) => s.healthTier === "fast" || s.healthTier === "stable");
    } else if (f === "verify") {
      list = list.filter((s) => s.healthTier === "verify");
    } else if (f === "broken") {
      list = list.filter((s) => s.healthTier === "muted");
    }
    if (q) {
      list = list.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.sourceUrl.toLowerCase().includes(q) ||
          (s.group || "").toLowerCase().includes(q)
      );
    }
    list.sort((a, b) => {
      const rank = (t: string) =>
        t === "fast" ? 0 : t === "stable" ? 1 : t === "verify" ? 2 : 3;
      const ra = rank(a.healthTier);
      const rb = rank(b.healthTier);
      if (ra !== rb) return ra - rb;
      const la = a.avgLatencyMs ?? Number.MAX_SAFE_INTEGER;
      const lb = b.avgLatencyMs ?? Number.MAX_SAFE_INTEGER;
      if (la !== lb) return la - lb;
      return a.name.localeCompare(b.name, "zh-Hans-CN");
    });
    return list;
  });

  const isBusy = () =>
    importingUrl() || importingFile() || importingPending() || verifyBusy() || clearingBroken();

  function closeManager() {
    if (isBusy()) return;
    sourceManagerOpen.set(false);
    pendingSourceImport.set(null);
    verifyingSource.set(null);
    inlineStatus.set("");
  }

  function goToDiscover() {
    if (isBusy()) return;
    sourceManagerOpen.set(false);
    pendingSourceImport.set(null);
    verifyingSource.set(null);
    openDiscoverNetSources();
  }

  async function importFromUrl() {
    const u = urlInput().trim();
    if (!u || importingUrl()) return;
    importingUrl.set(true);
    inlineStatus.set("");
    try {
      const res = await sipApi.importBookSources({ url: u });
      bookSources.set(res.sources);
      bookSourceSummary.set(res.summary);
      urlInput.set("");
      const total = res.added + res.updated;
      const msg = `✓ 已导入 ${total} 个书源，正在测速筛选…`;
      inlineStatus.set(msg);
      notify(msg);
      void runHealthCheckAll();
    } catch (e) {
      notify(`导入失败：${String(e)}`, "error");
    } finally {
      importingUrl.set(false);
    }
  }

  async function pickAndImportJson() {
    if (importingFile()) return;
    try {
      const res = await Picker.pickFiles({
        multiple: false,
        maxSize: 20 * 1024 * 1024,
        filters: [{ name: "书源 JSON", extensions: ["json"] }],
      });
      if (!res?.length) return;
      const first = res[0];
      if (first.status !== "read" || !first.file) {
        notify(`未能读取所选文件（${first.name}）`, "error");
        return;
      }
      importingFile.set(true);
      inlineStatus.set("");
      const text = await first.file.text();
      const imported = await sipApi.importBookSources({ json: text });
      bookSources.set(imported.sources);
      bookSourceSummary.set(imported.summary);
      const total = imported.added + imported.updated;
      const msg = `✓ 已导入 ${total} 个书源，正在测速筛选…`;
      inlineStatus.set(msg);
      notify(msg);
      void runHealthCheckAll();
    } catch (e) {
      notify(`导入书源文件失败：${String(e)}`, "error");
    } finally {
      importingFile.set(false);
    }
  }

  async function confirmPendingImport() {
    const p = pendingSourceImport();
    if (!p || importingPending()) return;
    importingPending.set(true);
    inlineStatus.set("");
    try {
      const res = await sipApi.importBookSources({
        json: p.rawJson,
        url: p.url,
      });
      bookSources.set(res.sources);
      bookSourceSummary.set(res.summary);
      pendingSourceImport.set(null);
      const total = res.added + res.updated;
      const msg = `✓ 已导入 ${total} 个书源，正在测速筛选…`;
      inlineStatus.set(msg);
      notify(msg);
      void runHealthCheckAll();
    } catch (e) {
      notify(`导入失败：${String(e)}`, "error");
    } finally {
      importingPending.set(false);
    }
  }

  async function runHealthCheckAll() {
    if (checkingAll()) return;
    checkingAll.set(true);
    inlineStatus.set("");
    try {
      const res = await sipApi.healthCheckBookSources();
      bookSources.set(res.sources);
      bookSourceSummary.set(res.summary);
      const okCount = res.summary.fast + res.summary.stable;
      const msg = `测速完成：${okCount} 可用 · ${res.summary.verify} 需验证 · ${res.summary.muted} 失效`;
      inlineStatus.set(msg);
      notify(msg);
    } catch (e) {
      notify(`测速失败：${String(e)}`, "error");
    } finally {
      checkingAll.set(false);
    }
  }

  async function recheckOne(sourceUrl: string) {
    if (checkingOneUrl()) return;
    checkingOneUrl.set(sourceUrl);
    try {
      const res = await sipApi.healthCheckBookSources(sourceUrl);
      bookSources.set(res.sources);
      bookSourceSummary.set(res.summary);
      const hit = res.results.find((r) => r.sourceUrl === sourceUrl);
      if (hit?.ok) notify(`✓ 测速正常 · ${hit.latencyMs ?? 0}ms`);
      else if (hit?.needsVerify) notify("该书源需要先在窗口里完成验证", "error");
      else notify("暂时无法连接该书源", "error");
    } catch (e) {
      notify(`测速失败：${String(e)}`, "error");
    } finally {
      checkingOneUrl.set(null);
    }
  }

  async function clearBrokenSources() {
    const targets = bookSources().filter((s) => s.healthTier === "muted");
    if (!targets.length || clearingBroken()) return;
    clearingBroken.set(true);
    try {
      let lastRes: Awaited<ReturnType<typeof sipApi.deleteBookSource>> | null = null;
      for (const s of targets) {
        lastRes = await sipApi.deleteBookSource(s.sourceUrl);
      }
      if (lastRes) {
        bookSources.set(lastRes.sources);
        bookSourceSummary.set(lastRes.summary);
      }
      if (filter() === "broken") filter.set("all");
      notify(`已清理 ${targets.length} 个失效书源`);
    } catch (e) {
      notify(`清理失败：${String(e)}`, "error");
    } finally {
      clearingBroken.set(false);
    }
  }

  async function startVerify(src: LegadoSourceItem) {
    verifyingSource.set(src);
    try {
      await sipApi.openBookSourceVerify(src.sourceUrl);
    } catch (e) {
      notify(`打开验证窗口失败：${String(e)}`, "error");
    }
  }

  async function completeVerify() {
    const src = verifyingSource();
    if (!src || verifyBusy()) return;
    verifyBusy.set(true);
    try {
      const res = await sipApi.completeBookSourceVerify(src.sourceUrl);
      bookSources.set(res.sources);
      bookSourceSummary.set(res.summary);
      const ok = res.check.find((r) => r.sourceUrl === src.sourceUrl)?.ok;
      verifyingSource.set(null);
      if (ok) notify(`✓ 「${src.name}」已恢复可用`);
      else notify(`已尝试同步状态，如仍无法访问可稍后再试`);
    } catch (e) {
      notify(`验证同步失败：${String(e)}`, "error");
    } finally {
      verifyBusy.set(false);
    }
  }

  async function toggleEnabled(src: LegadoSourceItem) {
    try {
      const res = await sipApi.toggleBookSource(src.sourceUrl, !src.enabled);
      bookSources.set(res.sources);
      bookSourceSummary.set(res.summary);
    } catch (e) {
      notify(`切换状态失败：${String(e)}`, "error");
    }
  }

  async function removeSource(src: LegadoSourceItem) {
    try {
      const res = await sipApi.deleteBookSource(src.sourceUrl);
      bookSources.set(res.sources);
      bookSourceSummary.set(res.summary);
      notify(`已移除书源「${src.name}」`);
    } catch (e) {
      notify(`移除失败：${String(e)}`, "error");
    }
  }

  const chips = computed(() => {
    const s = bookSourceSummary();
    return [
      { id: "all" as const, label: `全部 ${s.total}`, dot: "bg-muted-foreground/60" },
      { id: "usable" as const, label: `可用 ${usableCount()}`, dot: "bg-emerald-600 dark:bg-emerald-400" },
      { id: "verify" as const, label: `需验证 ${s.verify}`, dot: "bg-amber-600 dark:bg-amber-400" },
      { id: "broken" as const, label: `失效 ${s.muted}`, dot: "bg-rose-600 dark:bg-rose-400" },
    ];
  });

  function statusLabel(src: LegadoSourceItem): { text: string; cls: string } {
    if (!src.enabled) {
      return { text: "已停用", cls: "text-muted-foreground" };
    }
    if (src.healthTier === "verify") {
      return { text: "需验证", cls: "text-amber-700 dark:text-amber-400 font-medium" };
    }
    if (src.healthTier === "muted") {
      return { text: "暂不可用", cls: "text-rose-700 dark:text-rose-400" };
    }
    if (src.avgLatencyMs != null) {
      return {
        text: `可用 · ${src.avgLatencyMs}ms`,
        cls: "text-emerald-700 dark:text-emerald-400 font-medium",
      };
    }
    return { text: "未测速", cls: "text-muted-foreground" };
  }

  return (
    <If when={isNetBookSourcesEnabled() && sourceManagerOpen()}>
      <SipDialog
        title="网络书源"
        width={700}
        onClose={closeManager}
        closeDisabled={isBusy}
      >
        <View class="gap-3.5">
          {/* External Drag-Drop Pending Confirmation (shown only when pendingSourceImport is populated externally) */}
          <If when={Boolean(pendingSourceImport())}>
            <View class="rounded-xl border border-sip-dot/30 bg-sip-dot/[0.06] p-3.5 flex-row items-center justify-between gap-3">
              <View class="flex-1 min-w-0 gap-0.5">
                <Text class="text-[13px] font-semibold text-foreground line-clamp-1">
                  发现待导入书源：共 {pendingSourceImport()!.total} 个（新增 {pendingSourceImport()!.newCount} · 更新 {pendingSourceImport()!.updateCount}）
                </Text>
                <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                  {pendingSourceImport()!.label || "本地书源清单"}
                </Text>
              </View>
              <View class="flex-row items-center gap-2" style={{ flexShrink: 0 }}>
                <SipButton label="取消" size="sm" variant="ghost" onPress={() => pendingSourceImport.set(null)} />
                <SipButton
                  label="确认导入"
                  loadingLabel="导入中…"
                  loading={importingPending}
                  size="sm"
                  variant="primary"
                  onPress={() => void confirmPendingImport()}
                />
              </View>
            </View>
          </If>

          {/* ── STATE 1: EMPTY (0 sources) — Simple Onboarding ── */}
          <If when={bookSources().length === 0}>
            <View class="gap-3.5">
              <View class="rounded-xl border border-border bg-secondary/40 p-4 gap-3">
                <View class="flex-row items-center gap-2">
                  <Input
                    value={urlInput()}
                    onChange={(e) => urlInput.set(e.value)}
                    onSubmit={() => void importFromUrl()}
                    placeholder="粘贴书源链接或 GitHub 仓库（如 XIU2/Yuedu、freeok/so-novel）"
                    class="flex-1 h-9 rounded-lg border border-border bg-background px-3 text-[12.5px] text-foreground"
                  />
                  <SipButton
                    label="导入"
                    loadingLabel="导入中…"
                    loading={importingUrl}
                    disabled={() => !urlInput().trim()}
                    size="md"
                    variant="primary"
                    onPress={() => void importFromUrl()}
                  />
                </View>
                <View class="flex-row items-center justify-between flex-wrap gap-2">
                  <SipButton
                    label="选择本地 .json 文件…"
                    loadingLabel="导入中…"
                    loading={importingFile}
                    size="sm"
                    variant="secondary"
                    icon={FolderOpen}
                    onPress={() => void pickAndImportJson()}
                  />
                  <Text class="text-[11.5px] text-muted-foreground">
                    也支持直接把 .json 书源文件拖进书架。
                  </Text>
                </View>
              </View>

              <View class="rounded-xl border border-border bg-secondary/40 p-4 gap-2">
                <Text class="text-[13px] font-semibold text-foreground">导入后怎么用？</Text>
                <View class="gap-1.5">
                  <Text class="text-[12.5px] leading-[19px] text-muted-foreground">
                    1. 粘贴公开书源链接、GitHub 仓库地址（如 XIU2/Yuedu、freeok/so-novel）或选择本地 .json 文件，点击「导入」
                  </Text>
                  <Text class="text-[12.5px] leading-[19px] text-muted-foreground">
                    2. 在「发现好书」顶部直接搜书名，或在「网络书源」逛榜单，一键加入书架
                  </Text>
                  <Text class="text-[12.5px] leading-[19px] text-muted-foreground">
                    3. 遇到提示「需验证」的书源，点一下在窗口里打开站点确认即可
                  </Text>
                </View>
              </View>

              <View class="flex-row items-center justify-end pt-0.5">
                <SipButton label="关闭" size="sm" variant="ghost" onPress={closeManager} />
              </View>
            </View>
          </If>

          {/* ── STATE 2: POPULATED (>0 sources) — Full Management ── */}
          <If when={bookSources().length > 0}>
            <View class="gap-3">
              {/* Verification Confirmation Panel */}
              <If when={Boolean(verifyingSource())}>
                <View class="rounded-xl border border-amber-500/35 bg-amber-500/[0.08] p-3.5 gap-2">
                  <View class="flex-row items-center gap-2">
                    <Ico icon={AlertCircle} size={14} class="text-amber-700 dark:text-amber-400" />
                    <Text class="text-[12.5px] font-semibold text-foreground">
                      请在打开的「{verifyingSource()!.name}」窗口里正常打开页面或完成验证
                    </Text>
                  </View>
                  <Text class="text-[12px] text-muted-foreground leading-[18px]">
                    完成后点下方按钮即可恢复使用。
                  </Text>
                  <View class="flex-row items-center justify-end gap-2 mt-0.5">
                    <SipButton label="取消" size="xs" variant="ghost" onPress={() => verifyingSource.set(null)} />
                    <SipButton
                      label="已完成验证"
                      loadingLabel="复测中…"
                      loading={verifyBusy}
                      size="xs"
                      variant="primary"
                      onPress={() => void completeVerify()}
                    />
                  </View>
                </View>
              </If>

              {/* Compact Top Import Bar */}
              <View class="rounded-xl border border-border bg-secondary/40 p-2.5 gap-1.5">
                <View class="flex-row items-center gap-2">
                  <SipButton
                    label="选择 .json…"
                    loadingLabel="导入中…"
                    loading={importingFile}
                    size="sm"
                    variant="secondary"
                    icon={FolderOpen}
                    onPress={() => void pickAndImportJson()}
                  />
                  <Input
                    value={urlInput()}
                    onChange={(e) => urlInput.set(e.value)}
                    onSubmit={() => void importFromUrl()}
                    placeholder="粘贴书源链接或 GitHub 仓库（如 XIU2/Yuedu、freeok/so-novel）"
                    class="flex-1 h-8 rounded-lg border border-border bg-background px-2.5 text-[12px] text-foreground"
                  />
                  <SipButton
                    label="导入"
                    loadingLabel="导入中…"
                    loading={importingUrl}
                    disabled={() => !urlInput().trim()}
                    size="sm"
                    variant="secondary"
                    onPress={() => void importFromUrl()}
                  />
                </View>
                <If when={Boolean(inlineStatus())}>
                  <Text class="text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400 px-0.5">
                    {inlineStatus()}
                  </Text>
                </If>
              </View>

              {/* Filter & Actions Toolbar */}
              <View class="flex-row items-center justify-between flex-wrap gap-2">
                <View class="flex-row items-center flex-wrap gap-1.5">
                  <Each of={chips()}>
                    {(chip) => {
                      const active = () => filter() === chip().id;
                      return (
                        <View
                          role="button"
                          onPress={() => filter.set(chip().id)}
                          style={{ cursor: "pointer" }}
                          class={
                            active()
                              ? "h-7 px-2.5 rounded-full flex-row items-center gap-1.5 border border-border bg-background shadow-xs"
                              : "h-7 px-2.5 rounded-full flex-row items-center gap-1.5 border border-transparent bg-secondary/60 hover:bg-secondary"
                          }
                        >
                          <View class={`w-1.5 h-1.5 rounded-full ${chip().dot}`} />
                          <Text class={active() ? "text-[11.5px] font-semibold text-foreground" : "text-[11.5px] text-muted-foreground"}>
                            {chip().label}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>

                <View class="flex-row items-center gap-1.5">
                  <Input
                    value={keyword()}
                    onChange={(e) => keyword.set(e.value)}
                    placeholder="筛书源…"
                    class="h-7 rounded-lg border border-border bg-background px-2 text-[11.5px] text-foreground"
                    style={{ width: 130 }}
                  />
                  <SipButton
                    label="全部测速"
                    loadingLabel="测速中…"
                    loading={checkingAll}
                    size="xs"
                    variant="secondary"
                    icon={RefreshCw}
                    onPress={() => void runHealthCheckAll()}
                  />
                  <If when={bookSourceSummary().muted > 0}>
                    <SipButton
                      label="清理失效"
                      loadingLabel="清理中…"
                      loading={clearingBroken}
                      size="xs"
                      variant="ghost"
                      onPress={() => void clearBrokenSources()}
                    />
                  </If>
                </View>
              </View>

              {/* Source Rows */}
              <View class="rounded-xl border border-border bg-background overflow-hidden" style={{ maxHeight: 300 }}>
                <If
                  when={visibleSources().length > 0}
                  else={
                    <View class="py-8 items-center justify-center">
                      <Text class="text-[12.5px] text-muted-foreground">当前筛选条件下没有匹配的书源</Text>
                    </View>
                  }
                >
                  <Scroll contentStyle={{ padding: 6, gap: 2 }}>
                    <Each of={visibleSources()}>
                      {(src) => {
                        const busyOne = () => checkingOneUrl() === src().sourceUrl;
                        const st = () => statusLabel(src());
                        return (
                          <View class="flex-row items-center justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-muted/50">
                            <View class="flex-1 min-w-0 gap-0.5">
                              <View class="flex-row items-center gap-1.5">
                                <Text class="text-[12.5px] font-semibold text-foreground line-clamp-1">
                                  {src().name}
                                </Text>
                                <If when={src().hasExplore}>
                                  <Text class="text-[10px] px-1.5 py-0.5 rounded bg-secondary text-muted-foreground">榜单</Text>
                                </If>
                              </View>
                              <Text class="text-[11px] text-muted-foreground line-clamp-1">
                                {src().sourceUrl.replace(/^https?:\/\//, "")}
                                {src().lastErrMsg ? ` · ${src().lastErrMsg}` : src().group ? ` · ${src().group}` : ""}
                              </Text>
                            </View>

                            <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                              <View style={{ width: 92, alignItems: "flex-end" }}>
                                <If when={busyOne()} else={
                                  <Text class={`text-[11px] ${st().cls}`}>{st().text}</Text>
                                }>
                                  <SipSpinner size={12} />
                                </If>
                              </View>

                              <If
                                when={src().healthTier === "verify"}
                                else={
                                  <SipButton
                                    label="测速"
                                    size="xs"
                                    variant="ghost"
                                    onPress={() => void recheckOne(src().sourceUrl)}
                                  />
                                }
                              >
                                <SipButton
                                  label="去验证"
                                  size="xs"
                                  variant="secondary"
                                  icon={ExternalLink}
                                  onPress={() => void startVerify(src())}
                                />
                              </If>

                              <SipButton
                                label={src().enabled ? "停用" : "启用"}
                                size="xs"
                                variant="ghost"
                                onPress={() => void toggleEnabled(src())}
                              />

                              <View
                                role="button"
                                accessibilityLabel="删除书源"
                                onPress={() => void removeSource(src())}
                                style={{ cursor: "pointer" }}
                                class="w-6 h-6 rounded items-center justify-center hover:bg-rose-500/10 active:opacity-75"
                              >
                                <Ico icon={Trash2} size={12.5} class="text-muted-foreground" />
                              </View>
                            </View>
                          </View>
                        );
                      }}
                    </Each>
                  </Scroll>
                </If>
              </View>

              {/* Footer */}
              <View class="flex-row items-center justify-between pt-0.5">
                <SipButton label="关闭" size="sm" variant="secondary" onPress={closeManager} />
                <SipButton
                  label="去搜书与看榜单"
                  size="sm"
                  variant="primary"
                  icon={ChevronRight}
                  onPress={goToDiscover}
                />
              </View>
            </View>
          </If>
        </View>
      </SipDialog>
    </If>
  );
}
