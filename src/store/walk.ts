/**
 * [INPUT]: aiMemoryPrompt 提供主题评分。format 判断收听完成状态。热门划线复用原生缓存。sipApi 提供推荐、单集、生词、热门榜。appStore 与 bookStore 提供订阅、书摘和书目。
 * [OUTPUT]: 文章与播客过滤已读和已听完项，优先抽未遇内容，按记忆加权。漫步生词与查词卡共用收藏状态。walk 保留原题与译题，提供 cursor 游标与 canPrevious/canForward 双向历史漫游。书摘先抽书再抽句，回避最近的书。旧响应不覆盖新筛选。
 * [POS]: 只保存当前会话的浏览记录。选择内容不触发播放、已读或复习评分。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal } from "nsh";
import { sipApi } from "../api/client";
import { highlights, mediaShows, sipSettings, vocabBook } from "./appStore";
import { compileMemoryScorer } from "../utils/aiMemoryPrompt";
import { isEpisodeWatched } from "../utils/format";
import { books, reloadWeReadStatus, weReadStatus } from "./bookStore";
import type { BookItem, HighlightItem, MediaEpisode, VocabWord, WeReadBook, WeReadPopularItem } from "../types";

export const kinds = ["quote", "article", "podcast", "word"] as const;
type Kind = (typeof kinds)[number];
export type Filter = Kind | "all";
export type Encounter = { id: string } & (
  | { kind: "quote"; book: BookItem | WeReadBook; item: WeReadPopularItem | HighlightItem; saved: boolean }
  | { kind: "article"; title: string; titleZh?: string | null; summary: string; source: string; articleId: string }
  | { kind: "podcast"; episode: MediaEpisode }
  | { kind: "word"; word: VocabWord }
);

function shuffled<T>(input: readonly T[]) {
  const out = [...input];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

type Quote = Extract<Encounter, { kind: "quote" }>;
function bookKey(book: Quote["book"]) {
  return "bookId" in book ? "weread:" + book.bookId : book.id;
}

let revision=0;
const popular = new Map<string, {items:WeReadPopularItem[]; until:number}>();
const fetching = new Map<string, Promise<void>>();
export function clearWalkPopular(){ revision++; popular.clear(); fetching.clear(); }
function loadPopular(key: string, book: WeReadBook) {
  const active = fetching.get(key);
  if (active) return active;
  const generation=revision;
  const done = sipApi.fetchWeReadPopular(book.bookId).then(({ items }) => {
    if(generation!==revision)return;
    popular.set(key,{items:items.filter(q => q.markText?.trim()),until:Date.now()+60000});
    if (popular.size > 32) popular.delete([...popular.keys()][0]);
  }).finally(() => { if (fetching.get(key) === done) fetching.delete(key); });
  fetching.set(key, done);
  return done;
}

async function quotes(previous?: string): Promise<Encounter[]> {
  const status = weReadStatus() ?? await reloadWeReadStatus().catch(() => null);
  const owned = new Map<string, Quote["book"]>();
  for (const book of [...books(), ...(status?.books ?? []).filter(b=>status?.bookModes?.[b.bookId]!=="hidden")]) owned.set(bookKey(book), book);
  const personal = new Map<string, Map<string, Quote>>();
  for (const h of highlights()) {
    if (h.sourceKind !== "book" && h.sourceKind !== "weread") continue;
    const book = owned.get(h.sourceId);
    const text = h.quoteOrig.trim() || h.quoteZh?.trim();
    if (!book || !text) continue;
    const group = personal.get(h.sourceId) ?? new Map<string, Quote>();
    group.set(text, { kind: "quote", id: h.sourceId + "/" + text, book, item: h, saved: true });
    personal.set(h.sourceId, group);
  }
  // 先等概率抽书。缓存只影响加载速度，划线多的书不增加权重。
  const keys = shuffled([...owned.keys()].filter(key => personal.has(key) ||
    (status?.configured && key.startsWith("weread:") && !status.bookModes?.[key.slice(7)])));
  if (previous && keys.includes(previous)) keys.push(...keys.splice(keys.indexOf(previous), 1));
  let attempts = 0;
  let failed = false;
  for (const key of keys) {
    const book = owned.get(key)!;
    if ((popular.get(key)?.until??0)<=Date.now()) popular.delete(key);
    if ("bookId" in book && status?.configured && !status.bookModes?.[book.bookId] && !popular.has(key) && attempts < 3 && !failed) {
      attempts++;
      const job = loadPopular(key, book);
      try {
        await Promise.race([job, new Promise<void>(resolve => setTimeout(resolve, 2600))]);
        if (fetching.get(key) === job) failed = true;
      } catch { failed = true; }
    }
    const group = personal.get(key) ?? new Map<string, Quote>();
    for (const q of popular.get(key)?.items ?? []) {
      const text = q.markText.trim();
      group.set(text, { kind: "quote", book, item: q, id: key + "/" + text, saved: group.has(text) });
    }
    if (group.size) return [...group.values()];
  }
  if (failed) throw new Error("热门划线暂不可用");
  return [];
}


async function candidates(kind: Kind, previousBook?: string): Promise<Encounter[]> {
  switch (kind) {
    case "quote":
      return quotes(previousBook);
    case "word": {
      const book = await sipApi.getVocabBook();
      vocabBook.set(book);
      return book.words.filter((w) => w.word && w.meaning).map((word) => ({ kind, id: "word:" + word.id, word }));
    }
    case "podcast": {
      // 先抽订阅，再从全部音视频补足独立单集。
      const shows = shuffled(mediaShows().filter((show) => show.kind !== "youtube" && show.kind !== "single"));
      const sources = [...shows.slice(0, 3).map((show) => show.id), undefined];
      for (const showId of sources) {
        const { episodes } = await sipApi.listEpisodes(showId, 200, 0, undefined, undefined, undefined, {
          playbackFilter: "unread",
        });
        const audio = episodes.filter(ep => ep.audioUrl && !ep.videoId && !isEpisodeWatched(ep));
        if (audio.length) return audio.map(episode => ({ kind, id: "podcast:" + episode.id, episode }));
      }
      return [];
    }
    case "article": {
      const feed = await sipApi.getRecommendFeed({
        kind: "article",
        limit: 40,
        seed: Math.floor(Math.random() * 1000000),
      });
      const local = feed.items.filter(it => it.kind === "article" && !it.isExternal && (it.progress ?? 0) < 1);
      const items = local.length ? local
        : (await sipApi.listArticles({ limit: 80, onlyUnread: true })).articles.filter(a => !a.isRead);
      return items.map((a) => ({
        kind,
        id: "article:" + a.id,
        articleId: a.id,
        title: a.title,
        titleZh: a.titleZh,
        source: a.sourceName,
        summary: a.summary,
      }));
    }
  }
}

const memoryScorer = computed(() => compileMemoryScorer(sipSettings().aiMemoryMarkdown));

// 先去重，再抽一次。普通候选权重为 1，限制在 1/4 至 4 倍，保留偶遇机会。
function drawEncounter(pool: Encounter[], roll: number) {
  const kind = pool[0]?.kind;
  const score = kind === "podcast" || kind === "article" ? memoryScorer() : undefined;
  if (!score || pool.length <= 1) return pool[Math.floor(roll * pool.length)];
  let total = 0;
  const cumulative = pool.map(item => {
    const value = item.kind === "podcast"
      ? score(`${item.episode.title} ${item.episode.showTitle ?? ""}`)
      : item.kind === "article"
        ? score(`${item.title} ${item.titleZh ?? ""} ${item.summary?.slice(0, 240) ?? ""}`)
        : 0;
    total += 2 ** Math.max(-2, Math.min(2, value));
    return total;
  });
  const target = roll * total;
  return pool[cumulative.findIndex(limit => target < limit)];
}

export function createWalk(load = candidates, random = Math.random) {
  const filter = signal<Filter>("all");
  const trail = signal<Encounter[]>([]);
  const cursor = signal(-1);
  const busy = signal(false);
  const error = signal("");
  const only = signal(false);
  const current = () => (cursor() >= 0 ? trail()[cursor()] : undefined);
  const canPrevious = () => (error() ? cursor() >= 0 : cursor() > 0);
  const canForward = () =>
    !error() &&
    cursor() >= 0 &&
    cursor() < trail().length - 1 &&
    (filter() === "all" || trail()[cursor() + 1]?.kind === filter());
  let ticket = 0;

  async function next(mode = filter()) {
    const changed = mode !== filter();
    if (!changed && canForward()) {
      ++ticket;
      busy.set(false);
      only.set(false);
      cursor.set(cursor() + 1);
      return;
    }
    if (busy() && !changed) return;
    const request = ++ticket;
    only.set(false);
    filter.set(mode);
    busy.set(true);
    error.set("");
    const past = cursor() >= 0 ? trail().slice(0, cursor() + 1) : [];
    const recent = new Set(trail().map((it) => it.id));
    // 最近两类靠后，其他类型随机抽取。没有内容的类型自动跳过。
    const last = new Map<Kind, number>();
    past
      .slice(-2)
      .forEach((item, index) => last.set(item.kind, index));
    const order =
      mode === "all" ? shuffled(kinds).sort((a, b) => (last.get(a) ?? -1) - (last.get(b) ?? -1)) : [mode];
    const prior = [...past].reverse().find(it => it.kind === "quote");
    let fallback: Encounter[] | undefined;
    let unavailable = false;
    let fresh: Encounter[] = [];
    for (const kind of order) {
      try {
        const pool = await load(kind, prior?.kind === "quote" ? bookKey(prior.book) : undefined);
        if (request !== ticket) return;
        if (!pool.length) continue;
        fresh = pool.filter(item => !recent.has(item.id));
        if (fresh.length) break;
        if (!fallback) {
          const other = pool.filter(item => item.id !== current()?.id);
          fallback = other.length ? other : pool;
        }
      } catch {
        if (request !== ticket) return;
        unavailable = true;
      }
    }
    const choices = fresh.length ? fresh : fallback;
    const chosen = choices ? drawEncounter(choices, random()) : undefined;
    if (chosen?.kind === "podcast" && !chosen.episode.notes) {
      // 列表省略简介。只补当前一期，历史里不保存字幕、问答等大字段。
      const detail = await sipApi.getEpisodeDetail(chosen.episode.id).catch(() => null);
      if (request !== ticket) return;
      chosen.episode = { ...chosen.episode, notes: detail?.episode.notes?.slice(0, 2000) };
    }
    if (!chosen) {
      error.set(unavailable ? "暂时无法读取，稍后再试" : "还没有可漫步的内容");
    } else {
      if (chosen.id === current()?.id) {
        only.set(!changed);
      } else {
        const history = cursor() >= 0 ? trail().slice(0, cursor() + 1) : [];
        const updated = [...history.slice(-39), chosen];
        trail.set(updated);
        cursor.set(updated.length - 1);
      }
    }
    busy.set(false);
  }

  function previous() {
    if (!canPrevious()) return;
    ++ticket;
    busy.set(false);
    only.set(false);
    if (error()) {
      error.set("");
    } else {
      cursor.set(cursor() - 1);
    }
    if (filter() !== "all" && current()?.kind !== filter()) filter.set("all");
  }

  return { filter, current, trail, cursor, canPrevious, canForward, busy, error, only, next, previous };
}

export const walk = createWalk();
