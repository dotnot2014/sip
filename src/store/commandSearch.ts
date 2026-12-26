/**
 * [INPUT]: Storage 仅保存本地检索偏好。i18n 提供来源名称。sipApi 提供本地库、目录、博主、播客和视频频道查询。
 * [OUTPUT]: 无查询时跳过重复清空。读取偏好前仅查本机。createCommandSearch 按来源返回进度与结果。显式刷新去重。部分失败时只补查失败来源。
 * [POS]: 每个 CommandModal 持有一份会话。新词和关闭操作使所有旧请求失效。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Storage } from "nsh";
import { t } from "../utils/i18n";
import { sipApi } from "../api/client";
import type { BrainSearchHit, DiscoveryItem, MediaSearchResult, SocialSearchPerson } from "../types";
import { normDiscoverUrl, type CommandSearchScope } from "../utils/discoverSearch";

const labels = {
  local: () => t("command.local"),
  rss: () => t("command.rss"),
  social: () => t("command.social"),
  podcast: () => t("command.podcast"),
  bilibili: () => t("command.bilibili"),
  youtube: () => "YouTube",
};
type Source = keyof typeof labels;
type Channel =
  | Awaited<ReturnType<typeof sipApi.youtubeSearch>>["results"][number]
  | Awaited<ReturnType<typeof sipApi.bilibiliSearch>>["results"][number];

function channelResult(channel: Channel): MediaSearchResult {
  const bili = channel.source === "bilibili";
  return {
    title: channel.title, origTitle: channel.title, author: channel.author,
    intro: channel.intro ?? "", cover: channel.cover, feedUrl: channel.feedUrl,
    genre: bili ? t("command.biliCreator") : t("command.ytChannel"),
    episodes: bili ? channel.episodes ?? null : null, source: channel.source,
    isVideo: true, hasDeep: false, curated: false, subscribed: channel.subscribed,
  };
}

const LOCAL_ONLY_KEY = "sip.command.localOnly";

export function createCommandSearch() {
  // 先读偏好，再允许在线请求。读失败时保留本地模式。
  const localOnly = signal(true);
  const ready = signal(false);
  const holdQuery = signal(false);
  const libraryOnly = computed(() => !ready() || localOnly() || holdQuery());
  let saving = Promise.resolve();
  void Storage.getItem(LOCAL_ONLY_KEY).then(value => localOnly.set(value === "1"))
    .catch(() => {}).finally(() => ready.set(true));

  function chooseLocal(enabled: boolean, hasText: boolean) {
    // 退出本地模式时，框内原词须经再次提交才会参与联网检索。
    holdQuery.set(!enabled && hasText);
    localOnly.set(enabled);
    const save = () => Storage.setItem(LOCAL_ONLY_KEY, enabled ? "1" : "0");
    saving = saving.then(save, save);
    return saving;
  }

  const knowledgeHits = signal<BrainSearchHit[]>([]);
  const knowledgeTotal = signal(0);
  const socialResults = signal<SocialSearchPerson[]>([]);
  const rssResults = signal<DiscoveryItem[]>([]);
  const podcasts = signal<MediaSearchResult[]>([]);
  const bili = signal<MediaSearchResult[]>([]);
  const youtube = signal<MediaSearchResult[]>([]);
  const curated = signal<MediaSearchResult[]>([]);
  const pending = signal<Source[]>([]);
  const failed = signal<Source[]>([]);
  const loadingMoreScope = signal<string | null>(null);
  const deepFetchedKeys = signal<Record<string, boolean>>({});
  const started = new Set<Source>();
  let current = "";
  let generation = 0;

  const mediaResults = computed(() => {
    // 快的结果先显示。最终顺序取决于来源，网络返回顺序不改变排序。
    const seen = new Set<string>();
    return [...bili(), ...youtube(), ...podcasts(), ...curated()].filter(row => {
      const key = normDiscoverUrl(row.feedUrl);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });
  const searchingLocal = () => pending().includes("local");
  const searchingRss = () => pending().includes("rss");
  const searchingSocial = () => pending().includes("social");
  const feedsMedia = (source: Source) => ["rss", "podcast", "bilibili", "youtube"].includes(source);
  const searchingMedia = () => pending().some(feedsMedia);
  const searchingDiscover = () => pending().some(s => s !== "local");
  const failedSources = computed(() => failed().map(s => labels[s]()).join(t("command.sourceSeparator")));

  function failedIn(scope: CommandSearchScope) {
    if (scope === "all") return failed().length > 0;
    if (scope === "media") return failed().some(feedsMedia);
    return failed().some(s => s === scope);
  }

  function reset() {
    if (!current) return;
    generation++;
    current = "";
    started.clear();
    pending.set([]);
    failed.set([]);
    knowledgeHits.set([]);
    knowledgeTotal.set(0);
    socialResults.set([]);
    rssResults.set([]);
    podcasts.set([]);
    bili.set([]);
    youtube.set([]);
    curated.set([]);
    loadingMoreScope.set(null);
    deepFetchedKeys.set({});
  }

  function setCatalog(items: DiscoveryItem[]) {
    rssResults.set(items.filter(row => row.kind === "rss"));
    curated.set(items.filter(row => row.kind === "media").map(row => ({
      title: row.name, origTitle: row.name, author: row.subtitle, intro: row.description,
      cover: row.cover, feedUrl: row.url, source: row.isVideo ? "youtube" : "podcast",
      isVideo: row.isVideo, hasDeep: row.hasDeep, curated: true, subscribed: false,
    })));
  }

  async function request(source: Source, q: string, seq: number) {
    try {
      if (source === "local") {
        const res = await sipApi.hybridSearchKnowledge({ query: q, limit: 12 });
        if (seq !== generation) return;
        knowledgeHits.set(res.hits ?? []);
        knowledgeTotal.set(res.total ?? res.hits?.length ?? 0);
      } else if (source === "rss") {
        const res = await sipApi.queryDiscovery("all", q, 30);
        if (seq === generation) setCatalog(res.items ?? []);
      } else if (source === "social") {
        const res = await sipApi.searchSocialPeople(q, "all", 36);
        if (seq === generation) socialResults.set(res.results ?? []);
      } else if (source === "podcast") {
        const res = await sipApi.searchMedia(q);
        if (seq !== generation) return;
        podcasts.set(res.results ?? []);
        if (res.warning && !res.results?.length) failed.update(list => [...list, source]);
      } else {
        const res = source === "bilibili"
          ? await sipApi.bilibiliSearch(q, "channel", 8)
          : await sipApi.youtubeSearch(q, "channel", 8);
        if (seq === generation) (source === "bilibili" ? bili : youtube).set((res.results ?? []).map(channelResult));
      }
    } catch {
      if (seq === generation) failed.update(list => [...list, source]);
    } finally {
      if (seq === generation) pending.update(list => list.filter(s => s !== source));
    }
  }

  function start(q: string, sources: Source[]) {
    if (!q) return;
    if (current && current !== q) reset();
    current = q;
    const todo = sources.filter(s => !started.has(s) && (s === "local" || !libraryOnly()));
    if (!todo.length) return;
    pending.update(list => [...list, ...todo]);
    for (const source of todo) {
      started.add(source);
      void request(source, q, generation);
    }
  }

  function retryFailed() {
    const retry = failed();
    if (!retry.length) return;
    failed.set([]);
    for (const source of retry) started.delete(source);
    start(current, retry);
  }

  function searchAll(q: string, social: boolean, refresh = false) {
    // 同一次提交只发一轮请求。显式刷新保留旧卡片，等新数据到达再替换。
    if (refresh && q === current && !pending().length && !loadingMoreScope()) {
      if (failed().length) {
        retryFailed();
        return;
      }
      started.clear();
      deepFetchedKeys.set({});
    }
    const sources: Source[] = ["local", "rss", "podcast", "bilibili", "youtube"];
    if (social) sources.push("social");
    start(q, sources);
  }

  async function loadMore(scope: CommandSearchScope, platform: string) {
    const q = current;
    if (libraryOnly() && scope !== "local") return;
    const key = scope === "social" ? `social:${platform}` : scope;
    if (!q || loadingMoreScope() || deepFetchedKeys()[key]) return;
    const seq = generation;
    loadingMoreScope.set(key);
    try {
      if (scope === "social") {
        const res = await sipApi.searchSocialPeople(q, platform, 50);
        if (seq !== generation) return;
        const seen = new Set(socialResults().map(p => normDiscoverUrl(p.inputUrl)));
        const fresh = (res.results ?? []).filter(p => {
          const url = normDiscoverUrl(p.inputUrl);
          if (seen.has(url)) return false;
          seen.add(url);
          return true;
        });
        if (fresh.length) socialResults.update(list => [...list, ...fresh]);
      } else if (scope === "local") {
        const res = await sipApi.hybridSearchKnowledge({ query: q, limit: 30 });
        if (seq !== generation) return;
        knowledgeHits.set(res.hits ?? []);
        knowledgeTotal.set(res.total ?? res.hits?.length ?? 0);
      } else if (scope === "rss") {
        const res = await sipApi.queryDiscovery("all", q, 60);
        if (seq !== generation) return;
        setCatalog(res.items ?? []);
      }
      deepFetchedKeys.update(keys => ({ ...keys, [key]: true }));
    } catch (error) {
      if (seq === generation) throw error;
    } finally {
      if (seq === generation) loadingMoreScope.set(null);
    }
  }

  return {
    ready, localOnly, holdQuery, libraryOnly, chooseLocal,
    knowledgeHits, knowledgeTotal, rssResults, socialResults, mediaResults, failedSources, failedIn,
    searchingLocal, searchingRss, searchingSocial, searchingMedia, searchingDiscover,
    loadingMoreScope, deepFetchedKeys, loadMore, retryFailed, reset, searchAll,
    searchLocal: (q: string) => start(q, ["local"]),
  };
}
