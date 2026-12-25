/**
 * [INPUT]: bookStore (openBookReader, reloadBooks), sipApi, Popup, popupAnchor, SipDialog, SipButton, SipSpinner, Icons
 * [OUTPUT]: exports BookSourceReaderControls — anchored top-bar source switcher pill `[源名 · XXms ▾]`, candidate switch popover, cache-50-chapters action, and zero-offset EPUB 3 solidification dialog
 * [POS]: Mounted in BookReaderWorkspace top bar exclusively when `book().format === "legado"`
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Scroll, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import { openBookReader, reloadBooks } from "../store/bookStore";
import type { BookItem, LegadoSwitchCandidate } from "../types";
import { Archive, Check, ChevronDown, Ico, Layers, RefreshCw } from "./Icons";
import { Popup, popupAnchor } from "./Popup";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

export function BookSourceReaderControls(p: {
  book: () => BookItem | null | undefined;
  chapterIdx: () => number;
  onSourceSwitched: (matchedIdx: number) => void;
}) {
  const open = signal(false);
  const anchor = popupAnchor();
  const candidates = signal<LegadoSwitchCandidate[]>([]);
  const loading = signal(false);
  const switchingUrl = signal<string | null>(null);
  const caching = signal(false);
  const cacheDoneText = signal("");

  const epubOpen = signal(false);
  const onlyCached = signal(true);
  const solidifying = signal(false);

  const isLegado = computed(() => p.book()?.format === "legado");
  const meta = computed(() => p.book()?.serialMeta);
  const pillText = computed(() => {
    const m = meta();
    const name = m?.sourceName || "网络书源";
    const ms = m?.avgLatencyMs;
    return ms ? `${name} · ${ms}ms` : name;
  });

  async function loadCandidates() {
    const b = p.book();
    if (!b || loading()) return;
    loading.set(true);
    try {
      const res = await sipApi.listSwitchCandidates(b.id, p.chapterIdx());
      candidates.set(res.candidates);
    } catch (e) {
      notify(`查询候选书源失败：${String(e).replace(/^Error:\s*/i, "")}`, "error");
    } finally {
      loading.set(false);
    }
  }

  function togglePopover() {
    const next = !open();
    open.set(next);
    if (next) {
      cacheDoneText.set("");
      void loadCandidates();
    }
  }

  async function switchTo(c: LegadoSwitchCandidate) {
    const b = p.book();
    if (!b || switchingUrl() || c.isActive) return;
    switchingUrl.set(c.sourceUrl);
    try {
      const res = await sipApi.applySwitchSource({
        bookId: b.id,
        sourceUrl: c.sourceUrl,
        bookUrl: c.bookUrl,
        chapterIdx: p.chapterIdx(),
      });
      open.set(false);
      notify(`✓ 已切换至「${res.sourceName}」并对齐：${res.matchedTitle}`);
      p.onSourceSwitched(res.matchedIdx);
    } catch (e) {
      notify(`换源失败：${String(e).replace(/^Error:\s*/i, "")}`, "error");
    } finally {
      switchingUrl.set(null);
    }
  }

  async function cache50() {
    const b = p.book();
    if (!b || caching()) return;
    caching.set(true);
    cacheDoneText.set("");
    try {
      const res = await sipApi.cacheLegadoChapters(b.id, p.chapterIdx(), 50);
      cacheDoneText.set(`✓ 已离线 +${res.cachedAdded} 章`);
      void reloadBooks();
    } catch (e) {
      notify(`缓存失败：${String(e).replace(/^Error:\s*/i, "")}`, "error");
    } finally {
      caching.set(false);
    }
  }

  async function runSolidify() {
    const b = p.book();
    if (!b || solidifying()) return;
    solidifying.set(true);
    try {
      const res = await sipApi.solidifyLegadoToEpub(b.id, onlyCached());
      epubOpen.set(false);
      open.set(false);
      await reloadBooks();
      const mb = (res.fileSize / (1024 * 1024)).toFixed(2);
      notify(`✓ 已固化为本地典藏 EPUB 3（${mb} MB，全部划线与进度已无损保留）`);
      await openBookReader(b.id);
    } catch (e) {
      notify(`固化失败：${String(e)}`, "error");
    } finally {
      solidifying.set(false);
    }
  }

  return (
    <If when={isLegado()}>
      <View class="flex-row items-center gap-1">
        <View
          ref={anchor.ref}
          testID="book-source-pill"
          role="button"
          onPress={togglePopover}
          style={{ cursor: "pointer" }}
          class={
            open()
              ? "h-7 px-2 rounded-lg border border-border bg-accent flex-row items-center gap-1.5"
              : "h-7 px-2 rounded-lg border border-border bg-background hover:bg-accent flex-row items-center gap-1.5 active:opacity-75"
          }
        >
          <Ico icon={Layers} size={12.5} class="text-sip-accent" />
          <Text class="text-[11.5px] font-medium text-foreground line-clamp-1" style={{ maxWidth: 132 }}>
            {pillText()}
          </Text>
          <Ico icon={ChevronDown} size={11.5} class="text-muted-foreground" />
        </View>

        <If when={open()}>
          <Popup anchor={anchor} close={() => open.set(false)}>
            <View class="w-[340px] rounded-xl border border-border bg-card shadow-2xl overflow-hidden">
              <View class="px-3.5 py-2.5 border-b border-border flex-row items-center justify-between">
                <View class="gap-0.5">
                  <Text class="text-[12.5px] font-semibold text-foreground">
                    切换书源（第 {p.chapterIdx() + 1} 章）
                  </Text>
                  <Text class="text-[11px] text-muted-foreground">
                    按章号与标题归一化自动对齐
                  </Text>
                </View>
                <SipButton
                  label="测速"
                  size="xs"
                  variant="ghost"
                  icon={RefreshCw}
                  loading={loading}
                  onPress={() => void loadCandidates()}
                />
              </View>

              <View class="overflow-hidden" style={{ maxHeight: 240 }}>
                <If
                  when={loading() && candidates().length === 0}
                  else={
                    <If
                      when={candidates().length > 0}
                      else={
                        <View class="py-6 px-4 items-center justify-center">
                          <Text class="text-[12px] text-muted-foreground">
                            暂未检索到其他可用备用源，请先在管理书源启用更多优选源
                          </Text>
                        </View>
                      }
                    >
                      <Scroll style={{ maxHeight: 240 }} contentStyle={{ padding: 6, gap: 3 }}>
                        <Each of={candidates()}>
                          {(c) => {
                            const busy = () => switchingUrl() === c().sourceUrl;
                            return (
                              <View
                                role="button"
                                onPress={() => void switchTo(c())}
                                style={{ cursor: c().isActive ? "default" : "pointer" }}
                                class={
                                  c().isActive
                                    ? "rounded-lg bg-sip-dot/[0.08] border border-sip-dot/25 px-2.5 py-2 gap-0.5"
                                    : "rounded-lg border border-transparent hover:bg-muted px-2.5 py-2 gap-0.5 active:opacity-75"
                                }
                              >
                                <View class="flex-row items-center justify-between gap-2">
                                  <Text class="text-[12.5px] font-semibold text-foreground line-clamp-1">
                                    {c().sourceName}
                                  </Text>
                                  <View class="flex-row items-center gap-1.5">
                                    <If when={busy()} else={
                                      <Text class={c().isActive ? "text-[11px] font-semibold text-sip-accent" : "text-[11px] text-emerald-700 dark:text-emerald-400"}>
                                        {c().isActive ? "✓ 当前使用" : `${c().latencyMs}ms`}
                                      </Text>
                                    }>
                                      <SipSpinner size={11} />
                                    </If>
                                  </View>
                                </View>
                                <If when={Boolean(c().lastChapter)}>
                                  <Text class="text-[11px] text-muted-foreground line-clamp-1">
                                    最新：{c().lastChapter}
                                  </Text>
                                </If>
                              </View>
                            );
                          }}
                        </Each>
                      </Scroll>
                    </If>
                  }
                >
                  <View class="py-6 items-center justify-center gap-2">
                    <SipSpinner size={15} />
                    <Text class="text-[11.5px] text-muted-foreground">正在并发查找可用源…</Text>
                  </View>
                </If>
              </View>

              <View class="px-3 py-2 border-t border-border bg-secondary/40 flex-row items-center justify-between gap-2">
                <If when={Boolean(cacheDoneText())} else={
                  <SipButton
                    label="缓存后续 50 章"
                    loadingLabel="缓存中…"
                    loading={caching}
                    size="xs"
                    variant="secondary"
                    onPress={() => void cache50()}
                  />
                }>
                  <Text class="text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400">
                    {cacheDoneText()}
                  </Text>
                </If>
                <SipButton
                  label="固化 EPUB…"
                  size="xs"
                  variant="primary"
                  icon={Archive}
                  onPress={() => {
                    open.set(false);
                    epubOpen.set(true);
                  }}
                />
              </View>
            </View>
          </Popup>
        </If>

        <If when={epubOpen()}>
          <SipDialog
            title="固化为本地典藏 EPUB 3"
            width={440}
            onClose={() => { if (!solidifying()) epubOpen.set(false); }}
            closeDisabled={solidifying}
          >
            <View class="gap-3">
              <Text class="text-[12.5px] text-foreground leading-[19px]">
                将《{p.book()?.title}》封装为标准零偏移 Spine EPUB 3 并原地升级至本地书架（当前已缓存 {meta()?.cachedChapters ?? 0} / {meta()?.totalChapters ?? 0} 章）。
              </Text>
              <View class="rounded-xl border border-border bg-secondary/40 p-3 gap-2">
                <View
                  role="button"
                  onPress={() => onlyCached.update((v) => !v)}
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-2"
                >
                  <View
                    class={
                      onlyCached()
                        ? "w-4 h-4 rounded bg-primary items-center justify-center"
                        : "w-4 h-4 rounded border border-border bg-background"
                    }
                  >
                    <If when={onlyCached()}>
                      <Ico icon={Check} size={11} class="text-primary-foreground" />
                    </If>
                  </View>
                  <Text class="text-[12px] text-foreground">
                    仅封装已缓存章节（快速；取消勾选则自动补齐全部缺失章节）
                  </Text>
                </View>
                <Text class="text-[11px] text-muted-foreground leading-[16px]">
                  保留原 books.id 与章节槽位，所有五色划线、批注、书签与阅读进度无损保留；固化后支持 WebDAV 云同步与发往 Kindle。
                </Text>
              </View>
              <View class="flex-row justify-end gap-2 pt-1">
                <SipButton label="取消" size="sm" variant="ghost" onPress={() => epubOpen.set(false)} />
                <SipButton
                  label="开始固化"
                  loadingLabel="固化封装中…"
                  loading={solidifying}
                  size="sm"
                  variant="primary"
                  onPress={() => void runSolidify()}
                />
              </View>
            </View>
          </SipDialog>
        </If>
      </View>
    </If>
  );
}
