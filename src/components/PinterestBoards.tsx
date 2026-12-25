/**
 * [INPUT]: PinterestAccount 通知登录变化。sipApi 读取画板。appStore 提供现有订阅和 subscribeSmart。
 * [OUTPUT]: createPinterestBoards 提供画板入口和勾选弹窗。只有确认后才逐项订阅。
 * [POS]: 账号页与图库共用。退出清除候选并终止后续导入，已订阅的公开源独立保留。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { socialFeeds, subscribeSmart } from "../store/appStore";
import { t } from "../utils/i18n";
import { Check, Ico } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

type BoardList = Awaited<ReturnType<typeof sipApi.pinterestBoards>>;
type Board = BoardList["boards"][number];

export function createPinterestBoards() {
  const data = signal<BoardList | null>(null);
  const open = signal(false);
  const reading = signal(false);
  const failed = signal(false);
  const importing = signal(false);
  const filter = signal("");
  const selection = signal(new Set<string>());
  const failures = signal(new Set<string>());
  const report = signal("");
  let signedIn = false;
  let epoch = 0;

  const subscribed = computed(() => new Set(socialFeeds().map(feed => feed.url)));
  const visible = computed(() => {
    const term = filter().trim().toLowerCase();
    return (data()?.boards ?? []).filter(b => b.title.toLowerCase().includes(term));
  });
  const available = () => visible().filter(b => !subscribed().has(b.url));
  const targets = () => (data()?.boards ?? []).filter(b => selection().has(b.url) && !subscribed().has(b.url));
  const allChecked = () => available().length > 0 && available().every(b => selection().has(b.url));

  function clearForm() {
    filter.set("");
    selection.set(new Set());
    failures.set(new Set());
    report.set("");
  }

  function close() {
    if (importing()) return;
    open.set(false);
    clearForm();
  }

  async function load() {
    if (!signedIn || importing()) return;
    const ticket = ++epoch;
    clearForm();
    data.set(null);
    failed.set(false);
    reading.set(true);
    try {
      const result = await sipApi.pinterestBoards();
      if (ticket === epoch) data.set(result);
    } catch {
      if (ticket === epoch) failed.set(true);
    } finally {
      if (ticket === epoch) reading.set(false);
    }
  }

  // -- 登录窗轮询只在会话变化时触发读取。手动检查和已登录账号换号时重读。 --
  function session(active: boolean, refresh = false) {
    if (!active) {
      ++epoch;
      signedIn = false;
      data.set(null);
      reading.set(false);
      importing.set(false);
      failed.set(false);
      close();
    } else if (!signedIn || refresh) {
      signedIn = true;
      void load();
    }
  }
  cleanup(() => { ++epoch; signedIn = false; });

  function toggle(items: Board[], checked: boolean) {
    if (importing()) return;
    const next = new Set(selection());
    for (const b of items) {
      if (!subscribed().has(b.url)) checked ? next.add(b.url) : next.delete(b.url);
    }
    selection.set(next);
    report.set("");
  }

  async function submit() {
    const list = targets();
    if (!signedIn || importing() || !list.length) return;
    const ticket = epoch;
    const errors = new Set<string>();
    let done = 0;
    importing.set(true);
    failures.set(new Set());
    for (const [i, b] of list.entries()) {
      if (ticket !== epoch) return;
      report.set(t("pinterest.progress", { n: i + 1, total: list.length }));
      if (subscribed().has(b.url)) continue;
      try {
        await subscribeSmart(b.url, "social", undefined, false, true);
        ++done;
      } catch {
        errors.add(b.url);
      }
    }
    if (ticket !== epoch) return;
    failures.set(new Set(errors));
    selection.set(new Set(errors));
    filter.set("");
    report.set(t("pinterest.imported", { count: done }) +
      (errors.size ? " · " + t("pinterest.importFailed", { count: errors.size }) : ""));
    importing.set(false);
  }

  function Trigger() {
    return (
      <SipButton testID="pinterest-import-boards" variant="secondary" size="sm"
        label={() => t("pinterest.import") + (reading() ? "…" : data() ? " (" + data()!.boards.length + ")" : "")}
        onPress={() => { open.set(true); if (!data() && !reading()) void load(); }} />
    );
  }

  function Dialog() {
    return (
      <If when={open()}>
        <SipDialog open={true} testID="pinterest-boards" title={t("pinterest.import")}
          width={645} height={525} onClose={close} closeDisabled={importing}
          subtitle={() => (data() ? "@" + data()!.account + " · " : "") + t("pinterest.publicOnly")}
          bodyClass="flex-1 bg-background overflow-hidden"
          footerLeft={
            <If when={available().length > 0}>
              <SipButton size="sm" variant="ghost" disabled={importing} testID="pinterest-select-visible"
                label={() => t(allChecked() ? "pinterest.unselect" : "pinterest.select")}
                onPress={() => toggle(available(), !allChecked())} />
            </If>
          }
          footerRight={
            <>
              <SipButton size="sm" variant="secondary" testID="pinterest-dismiss" disabled={importing}
                label={t("pinterest.close")} onPress={close} />
              <SipButton size="sm" variant="primary" testID="pinterest-sync" loading={importing}
                disabled={() => !targets().length || importing()} onPress={() => void submit()}
                label={() => t("pinterest.sync") + " (" + targets().length + ")"} />
            </>
          }>
          <View class="px-5 py-3 gap-3 flex-1">
            <View class="flex-row gap-2 items-center">
              <View class="flex-1 border border-border rounded-lg px-3 py-2 bg-card">
                <Input testID="pinterest-filter" value={filter()} onChange={e => filter.set(e.value)}
                  placeholder={t("pinterest.filter")} class="text-[13px] text-foreground w-full" />
              </View>
              <SipButton testID="pinterest-refresh-boards" size="sm" variant="ghost" disabled={importing}
                loading={reading} label={t("pinterest.refresh")} onPress={() => void load()} />
            </View>
            <If when={Boolean(report())}>
              <Text testID="pinterest-import-report" class="text-[13px] font-medium text-foreground">{report()}</Text>
            </If>
            <If when={data()?.partial}>
              <Text class="text-[12px] text-muted-foreground">{t("pinterest.partial")}</Text>
            </If>
            <If when={reading() || failed() || !visible().length}>
              <Text class="text-[13px] text-muted-foreground py-3">{t(reading() ? "pinterest.reading" :
                failed() ? "pinterest.readFailed" : data()?.boards.length ? "pinterest.noMatch" : "pinterest.noBoards")}</Text>
            </If>
            <Scroll class="flex-1" contentClass="gap-1.5 pb-2">
              <Each of={visible()}>
                {(board, index) => {
                  const done = () => subscribed().has(board().url);
                  const checked = () => done() || selection().has(board().url);
                  return (
                    <View testID={"pinterest-board-" + index()} role="checkbox" accessibilityLabel={board().title}
                      accessibilityState={{ checked: checked(), disabled: done() || importing() }}
                      class="flex-row gap-3 items-center px-3 py-3 rounded-lg border border-border bg-card hover:bg-accent"
                      style={{ cursor: done() || importing() ? "default" : "pointer" }}
                      onPress={() => toggle([board()], !checked())}>
                      <View class={checked() ? "w-4 h-4 items-center justify-center rounded bg-primary" :
                        "w-4 h-4 rounded border border-border bg-background"}>
                        <If when={checked()}><Ico icon={Check} size={12} class="text-primary-foreground" /></If>
                      </View>
                      <Text class="flex-1 min-w-0 text-[14px] text-foreground line-clamp-1">{board().title}</Text>
                      <If when={done() || failures().has(board().url)}>
                        <Text class="text-[12px] text-muted-foreground">{t(done() ? "pinterest.followed" : "pinterest.retryBoard")}</Text>
                      </If>
                    </View>
                  );
                }}
              </Each>
            </Scroll>
          </View>
        </SipDialog>
      </If>
    );
  }
  return { Trigger, Dialog, session };
}
