/**
 * [INPUT]: depends on nsh primitives (effect, Image, Scroll, signal, Text, View), nsh/base (Input), nsh/desktop (Menu), sipApi, appStore (mediaShows, notify, deleteMediaShowById, openEpisode), YouTubeLoginDialog, BilibiliLoginDialog, PlatformIcon, SipButton, SipDialog, and Icons
 * [OUTPUT]: exports SocialVideoTab unified Settings › 社交平台 tab for YouTube and Bilibili (account connection, one-click subscription/following import, inline subscription list with filter/add/refresh/unsubscribe)
 * [POS]: Mounted inside SettingsSocialPanel alongside X, Weibo, Jike, and Zhihu tabs for consistent platform account & subscription management
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Image, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Menu } from "nsh/desktop";
import { sipApi } from "../api/client";
import { deleteMediaShowById, mediaShows, notify, openEpisodeFromCommand } from "../store/appStore";
import { bilibiliAuth, openBilibiliLogin, refreshBilibiliAuthStatus } from "./BilibiliLoginDialog";
import { Download, Ellipsis, Ico, Play, Plus, RefreshCw, Search, Trash2, Tv } from "./Icons";
import { PlatformIcon } from "./PlatformIcon";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { openTedLogin, refreshTedAuthStatus, tedAuth } from "./TedLoginDialog";
import { openYouTubeLogin, refreshYouTubeAuthStatus, youtubeSignedIn } from "./YouTubeLoginDialog";

export type ManagedVideoPlatform = "youtube" | "bilibili" | "ted";

interface ImportAccountItem {
  id: string;
  title: string;
  author: string;
  intro?: string;
  cover?: string | null;
  feedUrl: string;
  source: ManagedVideoPlatform;
  subscribed: boolean;
}

export function YouTubeBrandIcon(props: { size?: number }) {
  const sz = () => props.size ?? 14;
  const icoSz = () => Math.max(8, Math.round(sz() * 0.56));
  return (
    <View
      class="items-center justify-center rounded-md bg-[#FF0000] shrink-0"
      style={{ width: sz(), height: sz() }}
    >
      <Ico icon={Play} size={icoSz()} class="text-white" />
    </View>
  );
}

export function SocialVideoTab(props: { platform: ManagedVideoPlatform }) {
  const filter = signal("");
  const addInput = signal("");
  const adding = signal(false);
  const signingOut = signal(false);
  const refreshingId = signal<string | null>(null);
  const deletingId = signal<string | null>(null);

  // Import modal state
  const importOpen = signal(false);
  const importLoading = signal(false);
  const importError = signal<string | null>(null);
  const importItems = signal<ImportAccountItem[]>([]);
  const importFilter = signal("");
  const importSelected = signal<Set<string>>(new Set());
  const importBusy = signal(false);
  const importProgress = signal("");
  const importPage = signal(1);
  const importHasMore = signal(false);
  const importTotal = signal(0);

  effect(() => {
    if (youtubeSignedIn() === null) void refreshYouTubeAuthStatus();
    if (bilibiliAuth() === null) void refreshBilibiliAuthStatus();
    if (tedAuth() === null) void refreshTedAuthStatus();
  });

  const isYt = () => props.platform === "youtube";
  const isTed = () => props.platform === "ted";
  const isConnected = () =>
    isYt()
      ? Boolean(youtubeSignedIn())
      : isTed()
        ? Boolean(tedAuth()?.signedIn)
        : Boolean(bilibiliAuth()?.signedIn);

  const platformShows = () =>
    mediaShows().filter((s) =>
      isYt()
        ? s.kind === "youtube" || s.feedUrl.toLowerCase().includes("youtube.com")
        : isTed()
          ? s.kind === "ted" || s.feedUrl.toLowerCase().includes("ted.com")
          : s.kind === "bilibili" || s.feedUrl.toLowerCase().includes("bilibili.com")
    );

  const filteredShows = () => {
    const q = filter().trim().toLowerCase();
    if (!q) return platformShows();
    return platformShows().filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.author ?? "").toLowerCase().includes(q) ||
        s.feedUrl.toLowerCase().includes(q)
    );
  };

  function handleOpenLogin() {
    if (isYt()) {
      openYouTubeLogin(() => void refreshYouTubeAuthStatus());
    } else if (isTed()) {
      openTedLogin(() => void refreshTedAuthStatus());
    } else {
      openBilibiliLogin(() => void refreshBilibiliAuthStatus());
    }
  }

  async function handleSignOut() {
    if (signingOut()) return;
    signingOut.set(true);
    try {
      if (isYt()) {
        await sipApi.youtubeSignOut();
        youtubeSignedIn.set(false);
        notify("已退出 YouTube 登录态");
      } else if (isTed()) {
        await sipApi.tedSignOut();
        tedAuth.set({ signedIn: false, supported: true });
        notify("已退出 TED 登录态（不影响 Google / YouTube 会话）");
      } else {
        await sipApi.bilibiliSignOut();
        bilibiliAuth.set({ signedIn: false });
        notify("已退出 B 站登录态");
      }
    } catch (e) {
      notify(`退出失败：${String(e)}`, "error");
    } finally {
      signingOut.set(false);
    }
  }

  function openAccountMenu() {
    void Menu.popup([
      {
        label: "重新登录",
        onSelect: () => handleOpenLogin(),
      },
      {
        label: "退出当前账号",
        onSelect: () => void handleSignOut(),
      },
    ]);
  }

  async function handleQuickAdd() {
    const raw = addInput().trim();
    if (!raw || adding()) return;
    adding.set(true);
    try {
      const res = await sipApi.subscribeMedia(raw);
      if (res.shows) mediaShows.set(res.shows);
      addInput.set("");
      if (res.added?.show) {
        notify(`已订阅「${res.added.show.title}」`);
      } else if (res.added?.episode?.id) {
        notify(`已导入视频「${res.added.episode.title}」，正在打开精读…`);
        await openEpisodeFromCommand(res.added.episode.id);
      } else {
        notify("已添加到视听订阅");
      }
    } catch (e) {
      notify(`添加失败：${String(e)}`, "error");
    } finally {
      adding.set(false);
    }
  }

  async function handleRefreshShow(showId: string, title: string) {
    if (refreshingId() === showId) return;
    refreshingId.set(showId);
    try {
      await sipApi.refreshMedia(showId);
      const list = await sipApi.listShows();
      mediaShows.set(list.shows);
      notify(`已更新「${title}」最新节目`);
    } catch (e) {
      notify(`更新失败：${String(e)}`, "error");
    } finally {
      refreshingId.set(null);
    }
  }

  async function handleDeleteShow(showId: string, title: string) {
    if (deletingId() === showId) return;
    deletingId.set(showId);
    try {
      await deleteMediaShowById(showId);
      notify(`已取消订阅「${title}」`);
    } catch (e) {
      notify(`退订失败：${String(e)}`, "error");
    } finally {
      deletingId.set(null);
    }
  }

  async function openImportModal() {
    if (!isConnected()) {
      if (isYt()) {
        openYouTubeLogin(() => void openImportModal());
      } else if (isTed()) {
        openTedLogin(() => void openImportModal());
      } else {
        openBilibiliLogin(() => void openImportModal());
      }
      return;
    }
    importOpen.set(true);
    importFilter.set("");
    importError.set(null);
    importItems.set([]);
    importSelected.set(new Set());
    importPage.set(1);
    importHasMore.set(false);
    importTotal.set(0);
    await loadImportPage(1, false);
  }

  async function loadImportPage(page: number, append: boolean) {
    importLoading.set(true);
    importError.set(null);
    try {
      if (isYt()) {
        const res = await sipApi.youtubeSubscriptions();
        importItems.set(res.items as ImportAccountItem[]);
        importTotal.set(res.total);
        importHasMore.set(false);
      } else if (isTed()) {
        const res = await sipApi.tedMyList();
        importItems.set(
          res.items.map((it) => ({
            id: it.id,
            title: it.title,
            author: it.author,
            cover: it.cover,
            feedUrl: it.feedUrl,
            source: "ted" as const,
            subscribed: it.subscribed,
          }))
        );
        importTotal.set(res.total);
        importHasMore.set(false);
      } else {
        const res = await sipApi.bilibiliFollowings(page, 50);
        importItems.update((prev) =>
          append
            ? [...prev, ...(res.items as ImportAccountItem[])]
            : (res.items as ImportAccountItem[])
        );
        importPage.set(res.page);
        importHasMore.set(res.hasMore);
        importTotal.set(res.total);
      }
    } catch (e) {
      importError.set(String(e));
    } finally {
      importLoading.set(false);
    }
  }

  const subscribedFeedUrls = () => new Set(platformShows().map((s) => s.feedUrl));

  const filteredImportItems = () => {
    const q = importFilter().trim().toLowerCase();
    if (!q) return importItems();
    return importItems().filter(
      (it) =>
        it.title.toLowerCase().includes(q) ||
        (it.intro ?? "").toLowerCase().includes(q) ||
        it.author.toLowerCase().includes(q)
    );
  };

  function toggleImportSelect(feedUrl: string) {
    importSelected.update((prev) => {
      const next = new Set(prev);
      if (next.has(feedUrl)) next.delete(feedUrl);
      else next.add(feedUrl);
      return next;
    });
  }

  function selectAllUnsubscribed() {
    const existing = subscribedFeedUrls();
    const next = new Set(importSelected());
    for (const it of filteredImportItems()) {
      if (!it.subscribed && !existing.has(it.feedUrl)) {
        next.add(it.feedUrl);
      }
    }
    importSelected.set(next);
  }

  async function handleBatchImport() {
    const urls = Array.from(importSelected());
    if (urls.length === 0 || importBusy()) return;
    importBusy.set(true);
    let okCount = 0;
    let failCount = 0;
    for (let i = 0; i < urls.length; i++) {
      importProgress.set(`正在导入 ${i + 1}/${urls.length}…`);
      try {
        const res = await sipApi.subscribeMedia(urls[i]);
        if (res.shows) mediaShows.set(res.shows);
        okCount++;
      } catch {
        failCount++;
      }
    }
    importProgress.set("");
    importBusy.set(false);
    importSelected.set(new Set());
    notify(
      failCount > 0
        ? `已导入 ${okCount} 个订阅，${failCount} 个未能拉取（可能无公开视频）`
        : `已成功导入 ${okCount} 个订阅`
    );
    if (okCount > 0 && failCount === 0) {
      importOpen.set(false);
    }
  }

  return (
    <View testID={`social-tab-${props.platform}`} class="gap-4">
      {/* 1. Clean Hero Account Card (matches X / Weibo / Jike / Zhihu) */}
      <View class="rounded-2xl border border-border bg-card p-5 gap-3">
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-row items-center gap-3 flex-1 min-w-0">
            <If
              when={isYt()}
              else={<PlatformIcon platform={isTed() ? "ted" : "bilibili"} size={30} variant="badge" />}
            >
              <YouTubeBrandIcon size={30} />
            </If>
            <View class="flex-1 min-w-0 gap-0.5">
              <View class="flex-row items-center gap-2">
                <Text class="text-[14px] font-semibold text-foreground">
                  {isYt() ? "YouTube 账号" : isTed() ? "TED 账号" : "B 站账号"}
                </Text>
                <If
                  when={isConnected()}
                  else={
                    <View class="rounded-full bg-secondary px-2 py-0.5">
                      <Text class="text-[10.5px] font-medium text-muted-foreground">
                        未登录
                      </Text>
                    </View>
                  }
                >
                  <View class="flex-row items-center gap-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5">
                    <View class="rounded-full bg-emerald-500" style={{ width: 6, height: 6 }} />
                    <Text class="text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300">
                      {!isYt() && !isTed() && bilibiliAuth()?.uname
                        ? `已连接 · ${bilibiliAuth()?.uname}`
                        : "已连接"}
                    </Text>
                  </View>
                </If>
              </View>
              <Text class="text-[12px] text-muted-foreground">
                {isYt()
                  ? "登录后可一键导入你的 YouTube 订阅频道、搜索频道与单视频，并在代理触发机器人验证时自动复用会话。"
                  : isTed()
                    ? "支持 Google / Apple 或邮箱登录 TED，一键导入我的片单；所有公开 TED 演讲均自带官方英中双语字幕，免登录即可搜索与精听。"
                    : "扫码登录后可搜索 UP 主与视频、一键导入关注列表，并解锁 B 站高清播放流与官方/AI 字幕精读。"}
              </Text>
            </View>
          </View>

          <View class="flex-row items-center gap-2 shrink-0">
            <If
              when={isConnected()}
              else={
                <SipButton
                  testID={`social-${props.platform}-login-btn`}
                  size="sm"
                  variant="primary"
                  label={isYt() ? "登录 YouTube" : isTed() ? "登录 TED（支持 Google）" : "扫码登录 B 站"}
                  onPress={handleOpenLogin}
                />
              }
            >
              <SipButton
                testID={`social-${props.platform}-import-btn`}
                size="sm"
                variant="secondary"
                icon={Download}
                label={isYt() ? "导入订阅" : isTed() ? "导入我的片单" : "导入关注"}
                onPress={() => void openImportModal()}
              />
              <View
                role="button"
                onPress={openAccountMenu}
                style={{ cursor: "pointer" }}
                class="h-8 w-8 items-center justify-center rounded-lg border border-border bg-card hover:bg-muted active:opacity-75"
              >
                <Ico icon={Ellipsis} size={14} class="text-muted-foreground" />
              </View>
            </If>
          </View>
        </View>
      </View>

      {/* 2. Subscribed Channels / Uploaders Card */}
      <View class="rounded-2xl border border-border bg-card p-5 gap-3.5">
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-2">
            <Text class="text-[14px] font-semibold text-foreground">
              {isYt() ? "已订阅的 YouTube 频道" : isTed() ? "已订阅的 TED 主题" : "已订阅的 B 站 UP 主"}
            </Text>
            <View class="rounded-full bg-muted px-2 py-0.5">
              <Text class="text-[11px] font-medium text-muted-foreground">
                {String(platformShows().length)}
              </Text>
            </View>
          </View>
        </View>

        {/* Quick add bar */}
        <View class="flex-row items-center gap-2">
          <View class="flex-1 flex-row items-center gap-2 rounded-xl border border-border bg-background px-3 py-1.5">
            <Ico icon={Plus} size={13} class="text-muted-foreground" />
            <Input
              testID={`social-${props.platform}-add-input`}
              value={addInput()}
              placeholder={
                isYt()
                  ? "粘贴 YouTube 频道或视频链接…"
                  : isTed()
                    ? "粘贴 TED 演讲或主题链接…"
                    : "粘贴 B 站 UP 主或 BV 视频链接…"
              }
              onChange={(e) => addInput.set(e.value)}
              onSubmit={() => void handleQuickAdd()}
              class="flex-1 text-[12px] text-foreground"
            />
          </View>
          <SipButton
            size="sm"
            variant="secondary"
            label="添加"
            loadingLabel="添加中…"
            loading={adding}
            onPress={() => void handleQuickAdd()}
          />
        </View>

        {/* Filter bar */}
        <If when={platformShows().length > 0}>
          <View class="flex-row items-center gap-2 rounded-xl border border-border bg-background px-3 py-1.5">
            <Ico icon={Search} size={13} class="text-muted-foreground" />
            <Input
              value={filter()}
              placeholder={isYt() ? "筛选已订阅频道…" : isTed() ? "筛选已订阅 TED 主题…" : "筛选已订阅 UP 主…"}
              onChange={(e) => filter.set(e.value)}
              class="flex-1 text-[12px] text-foreground"
            />
          </View>
        </If>

        {/* List */}
        <If
          when={filteredShows().length > 0}
          else={
            <View class="rounded-xl border border-dashed border-border py-8 px-4 items-center gap-1.5">
              <Text class="text-[13px] font-medium text-foreground text-center">
                {platformShows().length === 0
                  ? isYt()
                    ? "还没有订阅频道"
                    : "还没有订阅 UP 主"
                  : "没有匹配订阅"}
              </Text>
              <Text class="text-[12px] text-muted-foreground text-center">
                可点击上方导入，或去「探索发现」搜索
              </Text>
            </View>
          }
        >
          <View class="rounded-xl border border-border overflow-hidden">
            <Each of={filteredShows()}>
              {(show, idx) => (
                <View
                  class={
                    idx() > 0
                      ? "flex-row items-center justify-between gap-3 px-3.5 py-2.5 border-t border-border/70 hover:bg-muted/40"
                      : "flex-row items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-muted/40"
                  }
                >
                  <View class="flex-row items-center gap-3 flex-1 min-w-0">
                    <If
                      when={Boolean(show().cover)}
                      else={
                        <View class="w-9 h-9 rounded-full bg-muted items-center justify-center shrink-0">
                          <Ico icon={Tv} size={14} class="text-muted-foreground" />
                        </View>
                      }
                    >
                      <Image
                        src={show().cover!}
                        class="w-9 h-9 rounded-full bg-muted shrink-0 object-cover"
                      />
                    </If>
                    <View class="flex-1 min-w-0 gap-0.5">
                      <Text class="text-[13px] font-medium text-foreground truncate">
                        {show().title}
                      </Text>
                      <Text class="text-[11.5px] text-muted-foreground truncate">
                        {show().feedUrl}
                      </Text>
                    </View>
                  </View>

                  <View class="flex-row items-center gap-1.5 shrink-0">
                    <SipButton
                      size="xs"
                      variant="secondary"
                      icon={RefreshCw}
                      label="更新"
                      loadingLabel="更新中…"
                      loading={() => refreshingId() === show().id}
                      onPress={() => void handleRefreshShow(show().id, show().title)}
                    />
                    <SipButton
                      size="xs"
                      variant="secondary"
                      icon={Trash2}
                      label="退订"
                      loadingLabel="退订中…"
                      loading={() => deletingId() === show().id}
                      onPress={() => void handleDeleteShow(show().id, show().title)}
                    />
                  </View>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>

      {/* Import modal */}
      <If when={importOpen()}>
        {() => (
          <SipDialog
            open={true}
            testID={`settings-${props.platform}-import-dialog`}
            width={620}
            height={620}
            onClose={() => {
              if (!importBusy()) importOpen.set(false);
            }}
            title={
              isYt()
                ? "导入我的 YouTube 订阅"
                : isTed()
                  ? "导入我的 TED 片单"
                  : "导入我的 B 站关注"
            }
            subtitle={
              importTotal() > 0
                ? isTed()
                  ? `共检测到 ${importTotal()} 条片单演讲，勾选后批量导入 Sip 视听库`
                  : `共检测到 ${importTotal()} 个账号，勾选后批量订阅到 Sip 视听库`
                : isTed()
                  ? "勾选你想导入 Sip 视听库精听的 TED 演讲（自带官方英中双语字幕）"
                  : "勾选你想在 Sip 里追更与字幕精读的创作者"
            }
            footerLeft={
              <View class="flex-row items-center gap-2">
                <SipButton
                  size="xs"
                  variant="secondary"
                  label="全选未订阅"
                  disabled={() => importLoading() || importBusy()}
                  onPress={selectAllUnsubscribed}
                />
                <If when={importHasMore()}>
                  <SipButton
                    size="xs"
                    variant="secondary"
                    label="加载更多"
                    loadingLabel="加载中…"
                    loading={importLoading}
                    onPress={() => void loadImportPage(importPage() + 1, true)}
                  />
                </If>
                <If when={importProgress() !== ""}>
                  <Text class="text-[11.5px] text-muted-foreground">{importProgress()}</Text>
                </If>
              </View>
            }
            footerRight={
              <View class="flex-row items-center gap-2">
                <SipButton
                  size="xs"
                  variant="secondary"
                  label="关闭"
                  disabled={importBusy}
                  onPress={() => importOpen.set(false)}
                />
                <SipButton
                  size="xs"
                  variant="primary"
                  label={`导入所选（${importSelected().size}）`}
                  loadingLabel="导入中…"
                  loading={importBusy}
                  disabled={() => importSelected().size === 0}
                  onPress={() => void handleBatchImport()}
                />
              </View>
            }
          >
            <View class="p-4 flex-1 flex-col gap-3 min-h-0">
              <View class="flex-row items-center gap-2 rounded-xl border border-border bg-background px-3 py-1.5">
                <Ico icon={Search} size={13} class="text-muted-foreground" />
                <Input
                  value={importFilter()}
                  placeholder="按名称或简介筛选…"
                  onChange={(e) => importFilter.set(e.value)}
                  class="flex-1 text-[12.5px] text-foreground"
                />
              </View>

              <If when={importError()}>
                {(err) => (
                  <View class="rounded-xl bg-[#FEF2F2] dark:bg-[#2A1515] px-3 py-2">
                    <Text class="text-[12px] text-[#B91C1C] dark:text-[#FCA5A5]">{err()}</Text>
                  </View>
                )}
              </If>

              <Scroll class="flex-1 min-h-0">
                <View class="flex-col gap-2 pr-1">
                  <If when={importLoading() && importItems().length === 0}>
                    <Text class="text-[12.5px] text-muted-foreground py-8 text-center">
                      正在拉取列表…
                    </Text>
                  </If>
                  <Each of={filteredImportItems()}>
                    {(item) => {
                      const already = () =>
                        item().subscribed || subscribedFeedUrls().has(item().feedUrl);
                      const checked = () => importSelected().has(item().feedUrl);
                      return (
                        <View
                          role="button"
                          onPress={() => {
                            if (!already()) toggleImportSelect(item().feedUrl);
                          }}
                          class={
                            checked()
                              ? "rounded-xl border border-primary/50 bg-primary/8 px-3 py-2 flex-row items-center gap-3"
                              : "rounded-xl border border-border/80 bg-card px-3 py-2 flex-row items-center gap-3 hover:bg-muted/40"
                          }
                        >
                          <If
                            when={Boolean(item().cover)}
                            else={
                              <View class="w-9 h-9 rounded-full bg-muted items-center justify-center shrink-0">
                                <Ico icon={Tv} size={14} class="text-muted-foreground" />
                              </View>
                            }
                          >
                            <Image
                              src={item().cover!}
                              class="w-9 h-9 rounded-full bg-muted shrink-0 object-cover"
                            />
                          </If>
                          <View class="flex-1 min-w-0 gap-0.5">
                            <Text class="text-[12.5px] font-medium text-foreground truncate">
                              {item().title}
                            </Text>
                            <If when={Boolean(item().intro)}>
                              <Text class="text-[11.5px] text-muted-foreground truncate">
                                {item().intro}
                              </Text>
                            </If>
                          </View>
                          <View class="shrink-0">
                            <If
                              when={already()}
                              else={
                                <View
                                  class={
                                    checked()
                                      ? "rounded-full bg-primary px-2.5 py-0.5"
                                      : "rounded-full border border-border px-2.5 py-0.5"
                                  }
                                >
                                  <Text
                                    class={
                                      checked()
                                        ? "text-[11px] font-medium text-primary-foreground"
                                        : "text-[11px] text-muted-foreground"
                                    }
                                  >
                                    {checked() ? "已勾选" : "选择"}
                                  </Text>
                                </View>
                              }
                            >
                              <Text class="text-[11px] text-emerald-600 dark:text-emerald-400">
                                已订阅
                              </Text>
                            </If>
                          </View>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </Scroll>
            </View>
          </SipDialog>
        )}
      </If>
    </View>
  );
}
