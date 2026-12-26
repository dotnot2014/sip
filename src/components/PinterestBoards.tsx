/**
 * [INPUT]: PinterestAccount 通知登录变化。sipApi 读取关注作者与公开画板。appStore 提供现有订阅和 subscribeSmart。
 * [OUTPUT]: createPinterestBoards 提供导入入口和双栏勾选弹窗（关注的作者 + 我的画板）。跨栏保留勾选，仅确认后逐项订阅。
 * [POS]: 账号页与图库共用。退出清除候选并终止后续导入，已订阅的公开源独立保留。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, Image, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { socialFeeds, subscribeSmart } from "../store/appStore";
import type { PinterestImportItem, PinterestImportList } from "../types";
import { t } from "../utils/i18n";
import { Check, Ico } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

type ImportTab = "following" | "boards";

export function createPinterestBoards() {
  const data = signal<PinterestImportList | null>(null);
  const open = signal(false);
  const tab = signal<ImportTab>("boards");
  const reading = signal(false);
  const failed = signal(false);
  const importing = signal(false);
  const filter = signal("");
  const selection = signal(new Set<string>());
  const failures = signal(new Set<string>());
  const report = signal("");
  let signedIn = false;
  let epoch = 0;

  const subscribed = computed(() => new Set(socialFeeds().map((feed) => feed.url)));
  const followingItems = computed(() => data()?.following ?? []);
  const boardItems = computed(() => data()?.boards ?? []);
  const totalCount = computed(() => followingItems().length + boardItems().length);

  const activeItems = computed(() => (tab() === "following" ? followingItems() : boardItems()));
  const allItems = computed(() => {
    const map = new Map<string, PinterestImportItem>();
    for (const item of [...followingItems(), ...boardItems()]) {
      if (!map.has(item.url)) map.set(item.url, item);
    }
    return Array.from(map.values());
  });

  const visible = computed(() => {
    const term = filter().trim().toLowerCase();
    return activeItems().filter(
      (item) =>
        item.title.toLowerCase().includes(term) ||
        (item.handle ?? "").toLowerCase().includes(term),
    );
  });
  const available = () => visible().filter((b) => !subscribed().has(b.url));
  const targets = () => allItems().filter((b) => selection().has(b.url) && !subscribed().has(b.url));
  const allChecked = () => available().length > 0 && available().every((b) => selection().has(b.url));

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
      if (ticket !== epoch) return;
      data.set(result);
      tab.set((result.following?.length ?? 0) > 0 ? "following" : "boards");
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
  cleanup(() => {
    ++epoch;
    signedIn = false;
  });

  function toggle(items: PinterestImportItem[], checked: boolean) {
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
        await subscribeSmart(b.url, "social", b.title, false, true);
        ++done;
      } catch {
        errors.add(b.url);
      }
    }
    if (ticket !== epoch) return;
    failures.set(new Set(errors));
    selection.set(new Set(errors));
    filter.set("");
    report.set(
      t("pinterest.imported", { count: done }) +
        (errors.size ? " · " + t("pinterest.importFailed", { count: errors.size }) : ""),
    );
    importing.set(false);
  }

  function Trigger() {
    return (
      <SipButton
        testID="pinterest-import-boards"
        variant="secondary"
        size="sm"
        label={() =>
          t("pinterest.import") +
          (reading() ? "…" : data() ? " (" + totalCount() + ")" : "")
        }
        onPress={() => {
          open.set(true);
          if (!data() && !reading()) void load();
        }}
      />
    );
  }

  function Dialog() {
    const emptyKey = () =>
      reading()
        ? "pinterest.reading"
        : failed()
          ? "pinterest.readFailed"
          : activeItems().length
            ? "pinterest.noMatch"
            : tab() === "following"
              ? "pinterest.noFollowing"
              : "pinterest.noBoards";

    return (
      <If when={open()}>
        <SipDialog
          open={true}
          testID="pinterest-boards"
          title={t("pinterest.import")}
          width={645}
          height={540}
          onClose={close}
          closeDisabled={importing}
          subtitle={() => (data() ? "@" + data()!.account + " · " : "") + t("pinterest.publicOnly")}
          bodyClass="flex-1 bg-background overflow-hidden"
          footerLeft={
            <If when={available().length > 0}>
              <SipButton
                size="sm"
                variant="ghost"
                disabled={importing}
                testID="pinterest-select-visible"
                label={() => t(allChecked() ? "pinterest.unselect" : "pinterest.select")}
                onPress={() => toggle(available(), !allChecked())}
              />
            </If>
          }
          footerRight={
            <>
              <SipButton
                size="sm"
                variant="secondary"
                testID="pinterest-dismiss"
                disabled={importing}
                label={t("pinterest.close")}
                onPress={close}
              />
              <SipButton
                size="sm"
                variant="primary"
                testID="pinterest-sync"
                loading={importing}
                disabled={() => !targets().length || importing()}
                onPress={() => void submit()}
                label={() => t("pinterest.sync") + " (" + targets().length + ")"}
              />
            </>
          }
        >
          <View class="px-5 py-3 gap-3 flex-1">
            <View class="flex-row items-center gap-1 rounded-lg border border-border bg-muted p-0.5 self-start">
              <SipButton
                testID="pinterest-import-tab-following"
                size="xs"
                variant={() => (tab() === "following" ? "secondary" : "ghost")}
                label={() => `${t("pinterest.importFollowing")} (${followingItems().length})`}
                onPress={() => {
                  tab.set("following");
                  filter.set("");
                }}
              />
              <SipButton
                testID="pinterest-import-tab-boards"
                size="xs"
                variant={() => (tab() === "boards" ? "secondary" : "ghost")}
                label={() => `${t("pinterest.importBoards")} (${boardItems().length})`}
                onPress={() => {
                  tab.set("boards");
                  filter.set("");
                }}
              />
            </View>

            <View class="flex-row gap-2 items-center">
              <View class="flex-1 border border-border rounded-lg px-3 py-2 bg-card">
                <Input
                  testID="pinterest-filter"
                  value={filter()}
                  onChange={(e) => filter.set(e.value)}
                  placeholder={t("pinterest.filter")}
                  class="text-[13px] text-foreground w-full"
                />
              </View>
              <SipButton
                testID="pinterest-refresh-boards"
                size="sm"
                variant="ghost"
                disabled={importing}
                loading={reading}
                label={t("pinterest.refresh")}
                onPress={() => void load()}
              />
            </View>

            <If when={Boolean(report())}>
              <Text testID="pinterest-import-report" class="text-[13px] font-medium text-foreground">
                {report()}
              </Text>
            </If>
            <If when={data()?.partial}>
              <Text class="text-[12px] text-muted-foreground">{t("pinterest.partial")}</Text>
            </If>
            <If when={reading() || failed() || !visible().length}>
              <Text class="text-[13px] text-muted-foreground py-3">{t(emptyKey())}</Text>
            </If>

            <Scroll class="flex-1" contentClass="gap-1.5 pb-2">
              <Each of={visible()}>
                {(item, index) => {
                  const done = () => subscribed().has(item().url);
                  const checked = () => done() || selection().has(item().url);
                  const thumb = () => item().avatar || item().cover || "";
                  const meta = () =>
                    [
                      item().handle,
                      item().followers ? `${item().followers} ${t("pinterest.followersUnit")}` : null,
                      item().pinCount != null ? `${item().pinCount} ${t("pinterest.pinsUnit")}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ");
                  const rowId = () =>
                    tab() === "following" ? "pinterest-following-" + index() : "pinterest-board-" + index();
                  return (
                    <View
                      testID={rowId()}
                      role="checkbox"
                      accessibilityLabel={item().title}
                      accessibilityState={{ checked: checked(), disabled: done() || importing() }}
                      class="flex-row gap-3 items-center px-3 py-2.5 rounded-lg border border-border bg-card hover:bg-accent"
                      style={{ cursor: done() || importing() ? "default" : "pointer" }}
                      onPress={() => toggle([item()], !checked())}
                    >
                      <View
                        class={
                          checked()
                            ? "w-4 h-4 items-center justify-center rounded bg-primary shrink-0"
                            : "w-4 h-4 rounded border border-border bg-background shrink-0"
                        }
                      >
                        <If when={checked()}>
                          <Ico icon={Check} size={12} class="text-primary-foreground" />
                        </If>
                      </View>
                      <If when={Boolean(thumb())}>
                        <View
                          class={
                            item().kind === "user"
                              ? "w-8 h-8 rounded-full overflow-hidden border border-border bg-muted shrink-0"
                              : "w-8 h-8 rounded-md overflow-hidden border border-border bg-muted shrink-0"
                          }
                        >
                          <Image src={thumb()} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                        </View>
                      </If>
                      <View class="flex-1 min-w-0 gap-0.5">
                        <Text class="text-[14px] text-foreground line-clamp-1">{item().title}</Text>
                        <If when={Boolean(meta())}>
                          <Text class="text-[11.5px] text-muted-foreground line-clamp-1">{meta()}</Text>
                        </If>
                      </View>
                      <If when={done() || failures().has(item().url)}>
                        <Text class="text-[12px] text-muted-foreground shrink-0">
                          {t(done() ? "pinterest.followed" : "pinterest.retryBoard")}
                        </Text>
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
