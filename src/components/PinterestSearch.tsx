/**
 * [INPUT]: DiscoverView 提供关键词。sipApi.pinterestSearch 调用原生资源接口。appStore 提供订阅列表、subscribeSmart 与大图灯箱。
 * [OUTPUT]: PinterestSearch 使用原生瀑布流与双栏卡片展示图片、作者和画板，支持分页、灯箱、预览与一键关注。
 * [POS]: 探索发现的 Pinterest 原生搜索工作台。不再内嵌搜索网页，仅保留外跳浏览器兜底。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, effect, Image, openUrl, Scroll, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { openImageLightbox, socialFeeds, subscribeSmart } from "../store/appStore";
import type {
  PinterestSearchBoard,
  PinterestSearchPin,
  PinterestSearchResult,
  PinterestSearchUser,
} from "../types";
import { isPinterestFeed } from "../utils/format";
import { t } from "../utils/i18n";
import { AdaptiveMediaGrid } from "./AdaptiveMediaGrid";
import { chunkRows } from "./DiscoverPrimitives";
import { SipButton } from "./SipButton";

const kinds = ["pins", "users", "boards"] as const;
type Kind = typeof kinds[number];
type SearchProps = { query: () => string; gallery: () => void; preview: (url: string) => void };

export function pinterestSearchUrl(query: string, kind: Kind = "pins") {
  const term = query.trim().replace(/^@/, "");
  return "https://www.pinterest.com/search/" + kind + "/?q=" + encodeURIComponent(term);
}

export function pinterestPreviewUrl(url: string) {
  const path = url.split(/[?#]/)[0].replace(/\/_created\/?$/, "/");
  return path.startsWith("https://") && isPinterestFeed(path) ? path : "";
}

export function PinterestSearch(props: SearchProps) {
  const preferredKind = signal<Kind>("pins");
  return (
    <View testID="pinterest-search" class="flex-1">
      <If
        when={props.query()}
        else={<Text class="px-6 py-4 text-[13px] text-muted-foreground">{t("pinterest.loading")}</Text>}
      >
        {(q) => (
          <SearchPage
            query={q}
            gallery={props.gallery}
            preview={props.preview}
            initial={q().startsWith("@") ? "users" : preferredKind()}
            select={(next) => preferredKind.set(next)}
          />
        )}
      </If>
    </View>
  );
}

function SearchPage(props: SearchProps & { initial: Kind; select: (kind: Kind) => void }) {
  const kind = signal<Kind>(props.initial);
  const pins = signal<PinterestSearchPin[]>([]);
  const users = signal<PinterestSearchUser[]>([]);
  const boards = signal<PinterestSearchBoard[]>([]);
  const bookmark = signal<string | null>(null);
  const loading = signal(false);
  const loadingMore = signal(false);
  const error = signal("");
  const subscribing = signal(new Set<string>());
  const gridWidth = signal(960);
  const cache = new Map<string, PinterestSearchResult>();

  let requestSeq = 0;
  let disposed = false;
  cleanup(() => {
    disposed = true;
    ++requestSeq;
  });

  const subscribed = computed(() => new Set(socialFeeds().map((f) => f.url.toLowerCase())));
  const pinCols = computed(() => Math.max(1, Math.min(5, Math.floor(gridWidth() / 208))));
  const cardCols = computed(() => (gridWidth() < 700 ? 1 : 2));

  const pinColumns = computed(() => {
    const groups = Array.from({ length: pinCols() }, () => [] as number[]);
    pins().forEach((_, i) => groups[i % groups.length].push(i));
    return groups;
  });

  const resultCount = computed(() => {
    if (kind() === "users") return users().length;
    if (kind() === "boards") return boards().length;
    return pins().length;
  });

  const externalUrl = () => pinterestSearchUrl(props.query(), kind());

  function applyResult(res: PinterestSearchResult, append: boolean) {
    if (res.kind === "users") {
      if (append) {
        const seen = new Set(users().map((u) => u.feedUrl.toLowerCase()));
        users.set([...users(), ...res.users.filter((u) => !seen.has(u.feedUrl.toLowerCase()))]);
      } else {
        users.set(res.users);
      }
    } else if (res.kind === "boards") {
      if (append) {
        const seen = new Set(boards().map((b) => b.feedUrl.toLowerCase()));
        boards.set([...boards(), ...res.boards.filter((b) => !seen.has(b.feedUrl.toLowerCase()))]);
      } else {
        boards.set(res.boards);
      }
    } else {
      if (append) {
        const seen = new Set(pins().map((p) => p.image));
        pins.set([...pins(), ...res.pins.filter((p) => !seen.has(p.image))]);
      } else {
        pins.set(res.pins);
      }
    }
    bookmark.set(res.bookmark ?? null);
  }

  async function runSearch(targetKind: Kind, opts?: { force?: boolean; append?: boolean }) {
    const q = props.query().trim();
    if (!q) return;
    const append = Boolean(opts?.append);
    const force = Boolean(opts?.force);
    const cacheKey = `${targetKind}:${q}`;
    if (!append && !force) {
      const cached = cache.get(cacheKey);
      if (cached) {
        error.set("");
        loading.set(false);
        loadingMore.set(false);
        applyResult(cached, false);
        return;
      }
    }
    const seq = ++requestSeq;
    const bm = append ? (bookmark() ?? undefined) : undefined;
    error.set("");
    if (append) {
      loadingMore.set(true);
    } else {
      loading.set(true);
      if (targetKind === "pins") pins.set([]);
      else if (targetKind === "users") users.set([]);
      else boards.set([]);
      bookmark.set(null);
    }
    try {
      const res = await sipApi.pinterestSearch(q, targetKind, bm, 24);
      if (disposed || seq !== requestSeq) return;
      if (!append) cache.set(cacheKey, res);
      applyResult(res, append);
    } catch (e) {
      if (disposed || seq !== requestSeq) return;
      error.set(t(String(e).includes("429") ? "pinterest.limited" : "pinterest.failed"));
    } finally {
      if (!disposed && seq === requestSeq) {
        loading.set(false);
        loadingMore.set(false);
      }
    }
  }

  effect(() => {
    void runSearch(kind());
  });

  function selectKind(next: Kind) {
    if (next === kind()) return;
    kind.set(next);
    props.select(next);
  }

  async function followFeed(url: string, title?: string) {
    const key = url.toLowerCase();
    if (subscribed().has(key) || subscribing().has(key)) return;
    const next = new Set(subscribing());
    next.add(key);
    subscribing.set(next);
    error.set("");
    try {
      await subscribeSmart(url, "social", title, false);
    } catch {
      if (!disposed) error.set(t("pinterest.followFailed"));
    } finally {
      if (!disposed) {
        const after = new Set(subscribing());
        after.delete(key);
        subscribing.set(after);
      }
    }
  }

  function openPinLightbox(index: number) {
    const items = pins();
    openImageLightbox(
      items.map((p) => p.image),
      index,
      {
        captions: items.map((p) => p.title),
        originUrls: items.map((p) => p.link),
      },
    );
  }

  function formatMeta(parts: (string | null | undefined)[]): string {
    return parts.filter(Boolean).join(" · ");
  }

  function PreviewStrip(stripProps: { urls: string[] }) {
    return (
      <If when={stripProps.urls.length > 0}>
        <View class="flex-row gap-1.5">
          <Each of={stripProps.urls.slice(0, 3)}>
            {(imgUrl) => (
              <View class="flex-1 min-w-0 h-20 rounded-lg overflow-hidden border border-border bg-muted/40">
                <Image src={imgUrl()} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
              </View>
            )}
          </Each>
        </View>
      </If>
    );
  }

  function UserCard(cardProps: { user: PinterestSearchUser; idx: number }) {
    const u = () => cardProps.user;
    const isDone = () => subscribed().has(u().feedUrl.toLowerCase());
    const isBusy = () => subscribing().has(u().feedUrl.toLowerCase());
    const meta = () =>
      formatMeta([
        u().handle,
        u().followers ? `${u().followers} ${t("pinterest.followersUnit")}` : null,
        u().pinCount != null ? `${u().pinCount} ${t("pinterest.pinsUnit")}` : null,
        u().boardCount != null ? `${u().boardCount} ${t("pinterest.boardsUnit")}` : null,
      ]);
    return (
      <View
        testID={`pinterest-user-${cardProps.idx}`}
        class="flex-1 min-w-0 rounded-xl border border-border bg-card p-3.5 gap-3 hover:bg-accent"
      >
        <View class="flex-row items-center gap-3">
          <View class="w-11 h-11 rounded-full overflow-hidden border border-border bg-muted items-center justify-center shrink-0">
            <If
              when={Boolean(u().avatar)}
              else={
                <Text class="text-[15px] font-semibold text-foreground">
                  {(u().fullName || u().username || "P").slice(0, 1).toUpperCase()}
                </Text>
              }
            >
              <Image src={u().avatar!} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
            </If>
          </View>
          <View class="flex-1 min-w-0 gap-0.5">
            <Text class="text-[14px] font-semibold text-foreground line-clamp-1">{u().fullName}</Text>
            <Text class="text-[12px] text-muted-foreground line-clamp-1">{meta()}</Text>
          </View>
        </View>
        <PreviewStrip urls={u().previews ?? []} />
        <View class="flex-row items-center justify-end gap-2">
          <SipButton
            testID={`pinterest-user-preview-${cardProps.idx}`}
            size="xs"
            variant="ghost"
            label={() => t("pinterest.preview")}
            onPress={() => props.preview(u().feedUrl)}
          />
          <SipButton
            testID={`pinterest-user-follow-${cardProps.idx}`}
            size="xs"
            variant={() => (isDone() ? "secondary" : "primary")}
            loading={isBusy}
            disabled={isDone}
            label={() => (isDone() ? t("pinterest.followed") : t("discover.subscribe"))}
            onPress={() => void followFeed(u().feedUrl, u().fullName)}
          />
        </View>
      </View>
    );
  }

  function BoardCard(cardProps: { board: PinterestSearchBoard; idx: number }) {
    const b = () => cardProps.board;
    const isDone = () => subscribed().has(b().feedUrl.toLowerCase());
    const isBusy = () => subscribing().has(b().feedUrl.toLowerCase());
    const meta = () =>
      formatMeta([
        b().ownerHandle || b().ownerName,
        b().pinCount != null ? `${b().pinCount} ${t("pinterest.pinsUnit")}` : null,
      ]);
    return (
      <View
        testID={`pinterest-board-result-${cardProps.idx}`}
        class="flex-1 min-w-0 rounded-xl border border-border bg-card p-3.5 gap-3 hover:bg-accent"
      >
        <View class="flex-row items-center gap-3">
          <View class="w-12 h-12 rounded-lg overflow-hidden border border-border bg-muted items-center justify-center shrink-0">
            <If
              when={Boolean(b().cover || b().ownerAvatar)}
              else={
                <Text class="text-[15px] font-semibold text-foreground">
                  {(b().title || "B").slice(0, 1).toUpperCase()}
                </Text>
              }
            >
              <Image
                src={(b().cover || b().ownerAvatar)!}
                style={{ width: "100%", height: "100%", objectFit: "cover" }}
              />
            </If>
          </View>
          <View class="flex-1 min-w-0 gap-0.5">
            <Text class="text-[14px] font-semibold text-foreground line-clamp-1">{b().title}</Text>
            <If when={Boolean(meta())}>
              <Text class="text-[12px] text-muted-foreground line-clamp-1">{meta()}</Text>
            </If>
          </View>
        </View>
        <If when={Boolean(b().description)}>
          <Text class="text-[12px] text-muted-foreground line-clamp-2">{b().description}</Text>
        </If>
        <PreviewStrip urls={b().previews ?? []} />
        <View class="flex-row items-center justify-end gap-2">
          <SipButton
            testID={`pinterest-board-preview-${cardProps.idx}`}
            size="xs"
            variant="ghost"
            label={() => t("pinterest.preview")}
            onPress={() => props.preview(b().feedUrl)}
          />
          <SipButton
            testID={`pinterest-board-follow-${cardProps.idx}`}
            size="xs"
            variant={() => (isDone() ? "secondary" : "primary")}
            loading={isBusy}
            disabled={isDone}
            label={() => (isDone() ? t("pinterest.followed") : t("discover.subscribe"))}
            onPress={() => void followFeed(b().feedUrl, b().title)}
          />
        </View>
      </View>
    );
  }

  return (
    <View class="flex-1 bg-background">
      <View class="flex-row flex-wrap items-center gap-2 px-6 py-2.5 border-b border-border">
        <SipButton
          testID="pinterest-return"
          size="sm"
          variant="secondary"
          label={() => t("pinterest.gallery")}
          onPress={props.gallery}
        />
        <Each of={[...kinds]}>
          {(item) => (
            <SipButton
              testID={"pinterest-kind-" + item()}
              size="sm"
              label={() => t(`pinterest.${item()}` as const)}
              variant={() => (kind() === item() ? "primary" : "ghost")}
              onPress={() => selectKind(item())}
            />
          )}
        </Each>
        <Text class="flex-1 min-w-0 text-[13px] font-medium text-foreground line-clamp-1">
          {"Pinterest · " + props.query() + (resultCount() > 0 ? " · " + resultCount() : "")}
        </Text>
        <SipButton
          testID="pinterest-search-refresh"
          size="sm"
          variant="ghost"
          loading={loading}
          label={() => t("pinterest.refresh")}
          onPress={() => void runSearch(kind(), { force: true })}
        />
        <SipButton
          size="sm"
          variant="ghost"
          label={() => t("pinterest.browser")}
          onPress={() => void openUrl(externalUrl())}
        />
      </View>

      <Scroll
        testID="pinterest-results"
        smoothWheel
        class="flex-1"
        contentClass="px-6 pt-4 pb-16 items-center"
      >
        <View
          class="w-full flex-col gap-4"
          style={{ maxWidth: 1040 }}
          onLayout={(e) => {
            const w = e.bounds.size.width;
            if (w > 0) gridWidth.set(w);
          }}
        >
          <If when={Boolean(error())}>
            <View class="flex-row items-center flex-wrap gap-3 rounded-xl border border-border bg-card px-4 py-3">
              <Text class="flex-1 min-w-0 text-[13px] text-muted-foreground">{error()}</Text>
              <SipButton
                testID="pinterest-search-retry"
                size="sm"
                variant="secondary"
                label={() => t("gallery.retry")}
                onPress={() => void runSearch(kind(), { force: true })}
              />
            </View>
          </If>

          <If when={loading() && resultCount() === 0}>
            <Text class="text-[13px] text-muted-foreground py-6">{t("pinterest.loading")}</Text>
          </If>

          <If when={!loading() && !error() && resultCount() === 0}>
            <View class="rounded-xl border border-border bg-card px-5 py-8 items-center">
              <Text class="text-[13px] text-muted-foreground">{t("pinterest.searchEmpty")}</Text>
            </View>
          </If>

          <If when={kind() === "pins" && pins().length > 0}>
            <View class="flex-row gap-3 items-start">
              <Each of={pinColumns()}>
                {(column) => (
                  <View class="flex-1 min-w-0 gap-4">
                    <Each of={column()}>
                      {(idx) => {
                        const pin = () => pins()[idx()];
                        const followUrl = () => pin().authorUrl || pin().boardUrl || "";
                        const followTitle = () => pin().authorName || pin().boardTitle || "Pinterest";
                        const followLabel = () => pin().authorHandle || pin().authorName || pin().boardTitle || "";
                        const isDone = () => Boolean(followUrl()) && subscribed().has(followUrl().toLowerCase());
                        const isBusy = () => Boolean(followUrl()) && subscribing().has(followUrl().toLowerCase());
                        return (
                          <View class="gap-1.5">
                            <AdaptiveMediaGrid
                              testID={`pinterest-pin-${idx()}`}
                              compact
                              maxSingleHeight={400}
                              images={[pin().image]}
                              title={pin().title}
                              originUrl={pin().link}
                              onOpen={() => openPinLightbox(idx())}
                            />
                            <View
                              role="button"
                              style={{ cursor: "pointer" }}
                              accessibilityLabel={t("pinterest.original")}
                              onPress={() => void openUrl(pin().link)}
                            >
                              <Text class="text-[12px] text-foreground/90 hover:text-foreground line-clamp-2">
                                {pin().title}
                              </Text>
                            </View>
                            <If when={Boolean(followUrl())}>
                              <View class="flex-row items-center justify-between gap-2">
                                <View
                                  role="button"
                                  style={{ cursor: "pointer" }}
                                  class="flex-1 min-w-0"
                                  onPress={() => props.preview(followUrl())}
                                >
                                  <Text class="text-[11.5px] text-muted-foreground hover:text-foreground line-clamp-1">
                                    {followLabel()}
                                  </Text>
                                </View>
                                <SipButton
                                  testID={`pinterest-pin-follow-${idx()}`}
                                  size="xs"
                                  variant={() => (isDone() ? "secondary" : "ghost")}
                                  loading={isBusy}
                                  disabled={isDone}
                                  label={() => (isDone() ? t("pinterest.followed") : t("discover.subscribe"))}
                                  onPress={() => void followFeed(followUrl(), followTitle())}
                                />
                              </View>
                            </If>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                )}
              </Each>
            </View>
          </If>

          <If when={kind() === "users" && users().length > 0}>
            <View class="flex-col gap-3">
              <Each of={chunkRows(users(), cardCols())}>
                {(row, rowIdx) => (
                  <View class="flex-row gap-3">
                    <Each of={row()}>
                      {(user, colIdx) => <UserCard user={user()} idx={rowIdx() * cardCols() + colIdx()} />}
                    </Each>
                    <If when={cardCols() === 2 && row().length < 2}>
                      <View class="flex-1" />
                    </If>
                  </View>
                )}
              </Each>
            </View>
          </If>

          <If when={kind() === "boards" && boards().length > 0}>
            <View class="flex-col gap-3">
              <Each of={chunkRows(boards(), cardCols())}>
                {(row, rowIdx) => (
                  <View class="flex-row gap-3">
                    <Each of={row()}>
                      {(board, colIdx) => <BoardCard board={board()} idx={rowIdx() * cardCols() + colIdx()} />}
                    </Each>
                    <If when={cardCols() === 2 && row().length < 2}>
                      <View class="flex-1" />
                    </If>
                  </View>
                )}
              </Each>
            </View>
          </If>

          <If when={Boolean(bookmark()) && resultCount() > 0}>
            <View class="items-center pt-2">
              <SipButton
                testID="pinterest-load-more"
                size="sm"
                variant="secondary"
                loading={loadingMore}
                disabled={loadingMore}
                label={() => t("pinterest.loadMore")}
                onPress={() => void runSearch(kind(), { append: true })}
              />
            </View>
          </If>
        </View>
      </Scroll>
    </View>
  );
}
