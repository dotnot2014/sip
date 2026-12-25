/**
 * [INPUT]: sipApi 以未读标记关闭的方式加载文章。articleFulltext 决定正文与媒体如何合并。
 * [OUTPUT]: 缓存后两篇正文、媒体和首屏译文。已开始的抓取回填原篇，切篇停止后续预取。
 * [POS]: 预取不写已读。打开文章时由 appStore 写入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sipApi, type ArticleFulltextResult } from "../api/client";
import type { ChatTurn, RssArticle, SipSettings } from "../types";
import {
  mergeArticleFulltext,
  needsFulltextEnrichment,
} from "./articleFulltext";
import {
  extractTranslatableBlocks,
  isPredominantlyForeignArticle,
} from "./bilingual";

export interface PrefetchedArticleEntry {
  article: RssArticle;
  chat: ChatTurn[];
  fetchedAt: number;
}

const MAX_CACHE_ITEMS = 24;
const PREFETCH_DELAY_MS = 800;
const PREFETCH_LOOKAHEAD = 2;
const FIRST_SCREEN_PARAGRAPHS = 10;
const CACHE_TTL_MS = 10 * 60 * 1000;

const articleCache = new Map<string, PrefetchedArticleEntry>();
const bilingualCache = new Map<string, Record<string, string>>();
const inFlightArticleIds = new Set<string>();
const inFlightBilingualIds = new Set<string>();

let prefetchTimer: ReturnType<typeof setTimeout> | null = null;
let prefetchEpoch = 0;

function trimMap<T>(map: Map<string, T>) {
  while (map.size > MAX_CACHE_ITEMS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

export function getPrefetchedArticle(id: string): PrefetchedArticleEntry | null {
  const hit = articleCache.get(id);
  if (!hit) return null;
  if (Date.now() - hit.fetchedAt > CACHE_TTL_MS) {
    articleCache.delete(id);
    return null;
  }
  // Refresh LRU recency
  articleCache.delete(id);
  articleCache.set(id, hit);
  return hit;
}

export function setPrefetchedArticle(article: RssArticle, chat: ChatTurn[]) {
  articleCache.delete(article.id);
  articleCache.set(article.id, {
    article,
    chat,
    fetchedAt: Date.now(),
  });
  trimMap(articleCache);
}

export function updatePrefetchedArticle(articleId: string, update: (article: RssArticle) => RssArticle) {
  const hit = articleCache.get(articleId);
  if (!hit) return null;
  const article = update(hit.article);
  if (article !== hit.article) {
    articleCache.set(articleId, { ...hit, article, fetchedAt: Date.now() });
  }
  return article;
}

export function getPrefetchedBilingual(articleId: string): Record<string, string> | null {
  const hit = bilingualCache.get(articleId);
  if (!hit) return null;
  bilingualCache.delete(articleId);
  bilingualCache.set(articleId, hit);
  return { ...hit };
}

export function mergePrefetchedBilingual(
  articleId: string,
  entries: Record<string, string>
) {
  if (!articleId || !entries || Object.keys(entries).length === 0) return;
  const prev = bilingualCache.get(articleId) ?? {};
  const merged = { ...prev, ...entries };
  bilingualCache.delete(articleId);
  bilingualCache.set(articleId, merged);
  trimMap(bilingualCache);
}

export function cancelScheduledPrefetch() {
  prefetchEpoch += 1;
  if (prefetchTimer) {
    clearTimeout(prefetchTimer);
    prefetchTimer = null;
  }
}

export function clearPrefetchCache() {
  cancelScheduledPrefetch();
  articleCache.clear();
  bilingualCache.clear();
  inFlightArticleIds.clear();
  inFlightBilingualIds.clear();
}

export interface SchedulePrefetchOptions {
  currentId: string;
  list: RssArticle[];
  settings: SipSettings;
  attemptedFulltextIds?: Set<string>;
  onFulltextPatched?: (articleId: string, link: string, result: ArticleFulltextResult) => void;
}

/**
 * After the user settles on an article for 800ms, silently warms the next 2 articles in the list:
 * 1) Full SQLite article payload + chat history;
 * 2) 3-layer readability fulltext extraction if the body is truncated/image-only;
 * 3) First-screen (up to 10 paragraphs) bilingual translation when bilingual mode is enabled.
 */
export function scheduleNextArticlesPrefetch(opts: SchedulePrefetchOptions) {
  cancelScheduledPrefetch();
  if (opts.settings.prefetchEnabled === false) return;
  const idx = opts.list.findIndex((a) => a.id === opts.currentId);
  if (idx < 0) return;

  const candidates = opts.list
    .slice(idx + 1, idx + 1 + PREFETCH_LOOKAHEAD)
    .filter((a) => Boolean(a?.id));
  if (candidates.length === 0) return;

  const epoch = prefetchEpoch;
  const wantBilingual =
    (opts.settings.bilingualDefaultMode ??
      (opts.settings.autoBilingual === false ? "orig" : "bilingual")) !== "orig";

  prefetchTimer = setTimeout(() => {
    prefetchTimer = null;
    void runSequentialPrefetch(epoch, candidates, wantBilingual, opts);
  }, PREFETCH_DELAY_MS);
}

async function runSequentialPrefetch(
  epoch: number,
  candidates: RssArticle[],
  wantBilingual: boolean,
  opts: SchedulePrefetchOptions
) {
  for (const stub of candidates) {
    if (epoch !== prefetchEpoch) return;
    const id = stub.id;
    let fullArticle: RssArticle | null = getPrefetchedArticle(id)?.article ?? null;

    // 1. Warm article record + chat from local SQLite
    if (!fullArticle && !inFlightArticleIds.has(id)) {
      inFlightArticleIds.add(id);
      try {
        const res = await sipApi.getArticle(id, { markRead: false });
        if (epoch !== prefetchEpoch) return;
        fullArticle = res.article;
        setPrefetchedArticle(res.article, Array.isArray(res.chat) ? res.chat : []);
      } catch {
        continue;
      } finally {
        inFlightArticleIds.delete(id);
      }
    }

    if (!fullArticle || epoch !== prefetchEpoch) continue;

    // 2. Warm fulltext extraction for truncated/image-only web articles
    if (
      !fullArticle.rewriteBody &&
      !fullArticle.translationMd &&
      needsFulltextEnrichment(fullArticle) &&
      !opts.attemptedFulltextIds?.has(id)
    ) {
      opts.attemptedFulltextIds?.add(id);
      try {
        const link = fullArticle.link;
        const res = await sipApi.fetchArticleFulltext(link, id);
        // 切到预取的文章后，已发出的请求仍可回填。后续文章由新预取序列接手。
        const latest = getPrefetchedArticle(id)?.article;
        if (!latest || latest.link !== link) continue;
        const merged = mergeArticleFulltext(latest, link, res);
        fullArticle = merged;
        if (merged !== latest) {
          updatePrefetchedArticle(id, () => merged);
          opts.onFulltextPatched?.(id, link, res);
        }
      } catch {
        // Silent background failure — user can still manually extract when opened
      }
    }

    if (epoch !== prefetchEpoch) return;

    // 3. Warm first-screen bilingual paragraphs (up to 10 blocks) for foreign articles
    if (
      wantBilingual &&
      !fullArticle.rewriteBody &&
      !fullArticle.translationMd &&
      !inFlightBilingualIds.has(id)
    ) {
      const rawHtml = fullArticle.contentHtml || fullArticle.summary || "";
      const fmt = fullArticle.origin === "obsidian" ? "markdown" : "html";
      if (rawHtml && isPredominantlyForeignArticle(rawHtml, fullArticle.title, fmt)) {
        const { translatableTexts } = extractTranslatableBlocks(rawHtml, fmt);
        const existing = bilingualCache.get(id) ?? {};
        const firstScreenMissing = translatableTexts
          .slice(0, FIRST_SCREEN_PARAGRAPHS)
          .filter((t) => !existing[t]);
        if (firstScreenMissing.length > 0) {
          inFlightBilingualIds.add(id);
          try {
            const trRes = await sipApi.translateBilingualParagraphs(firstScreenMissing, {
              force: false,
              title: fullArticle.titleZh || fullArticle.title,
              author: fullArticle.sourceName,
            });
            if (epoch !== prefetchEpoch) return;
            const trs = trRes?.translations ?? [];
            const nextMap: Record<string, string> = {};
            firstScreenMissing.forEach((orig, i) => {
              const zh = trs[i]?.trim();
              if (zh) nextMap[orig] = zh;
            });
            mergePrefetchedBilingual(id, nextMap);
          } catch {
            // Silent background failure
          } finally {
            inFlightBilingualIds.delete(id);
          }
        }
      }
    }
  }
}
