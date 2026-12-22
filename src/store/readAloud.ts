/**
 * [INPUT]: depends on computed, signal, Storage from "nsh", sipApi, appStore (activeArticle, articles, notify, openArticle), sipTts, ttsCatalog, ttsText
 * [OUTPUT]: exports ARTICLE_TTS_OWNER, readingArticle, autoNextRewrite, articleSpeechActive, startArticleSpeech, stopArticleSpeech, playNextRewriteNow, inline host registry (setInlineTtsHost / inlineTtsHosts) for the global mini bar
 * [POS]: 文章朗读的全局会话：离开阅读页或切换文章后继续后台播放；读完一篇后随机续播下一篇「AI 改写」大白话讲解
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Storage } from "nsh";
import { sipApi } from "../api/client";
import { activeArticle, articles, notify, openArticle } from "./appStore";
import type { RssArticle } from "../types";
import { sipTts } from "../utils/ttsController";
import { resolveActiveTtsProfile, type TtsProfile } from "../utils/ttsCatalog";
import { extractArticleSpeechSentences, speechFingerprint } from "../utils/ttsText";

export const ARTICLE_TTS_OWNER = "article-reader";
const AUTO_NEXT_KEY = "sip.readAloud.autoNextRewrite";

export interface ReadingArticle {
  id: string;
  title: string;
  sourceName: string;
}

export const readingArticle = signal<ReadingArticle | null>(null);
export const autoNextRewrite = signal<boolean>(true);
void Storage.getItem(AUTO_NEXT_KEY)
  .then((v) => {
    if (v === "0") autoNextRewrite.set(false);
  })
  .catch(() => {});
export const continuingNext = signal(false);

export function setAutoNextRewrite(on: boolean): void {
  autoNextRewrite.set(on);
  void Storage.setItem(AUTO_NEXT_KEY, on ? "1" : "0").catch(() => {});
}

export const articleSpeechActive = computed(() => {
  if (!sipTts.isOwner(ARTICLE_TTS_OWNER)) return false;
  const st = sipTts.state();
  return st === "loading" || st === "playing" || st === "paused" || st === "error" || continuingNext();
});

// ── Inline hosts: views that already show controls for an owner hide the global mini bar ──
export const inlineTtsHosts = signal<Record<string, number>>({});

export function setInlineTtsHost(owner: string, visible: boolean): void {
  inlineTtsHosts.update((m) => {
    const n = Math.max(0, (m[owner] ?? 0) + (visible ? 1 : -1));
    const next = { ...m };
    if (n === 0) delete next[owner];
    else next[owner] = n;
    return next;
  });
}

// ── Session ──────────────────────────────────────────────────────────────────
const played = new Set<string>();
let sessionSeq = 0;

export interface ArticleSpeechStart {
  article: Pick<RssArticle, "id" | "title" | "sourceName"> & { rewriteTitle?: string | null; titleZh?: string | null };
  sentences: string[];
  index?: number;
  profile?: TtsProfile;
  progressKey?: string;
  fingerprint?: string;
  selectionOnly?: boolean;
}

export function startArticleSpeech(opts: ArticleSpeechStart): void {
  const seq = ++sessionSeq;
  const art = opts.article;
  readingArticle.set({
    id: art.id,
    title: art.rewriteTitle || art.titleZh || art.title,
    sourceName: art.sourceName,
  });
  played.add(art.id);
  continuingNext.set(false);
  const selectionOnly = Boolean(opts.selectionOnly);
  sipTts.start({
    ownerId: ARTICLE_TTS_OWNER,
    items: opts.sentences.map((text) => ({ text })),
    index: opts.index,
    profile: opts.profile,
    progressKey: opts.progressKey,
    fingerprint: opts.fingerprint,
    selectionOnly,
    callbacks: {
      hasNextSection: () => !selectionOnly && autoNextRewrite(),
      onNeedNextSection: () => {
        if (seq !== sessionSeq) return;
        void continueWithRandomRewrite(art.id);
      },
    },
  });
}

export function stopArticleSpeech(): void {
  sessionSeq++;
  continuingNext.set(false);
  sipTts.stop(ARTICLE_TTS_OWNER);
  readingArticle.set(null);
}

/** Speakable sentences for an article's AI 改写 (大白话讲解) version. */
export function rewriteSpeechSentences(art: RssArticle, engine: string): string[] {
  return extractArticleSpeechSentences(art.rewriteBody || "", {
    title: art.rewriteTitle || art.titleZh || art.title,
    engine,
  });
}

/** Picks rewrite candidates from the current list: unread first, never the one just read. */
export function pickRewriteCandidates(list: RssArticle[], currentId: string, alreadyPlayed: Set<string>): RssArticle[] {
  const pool = list.filter((a) => a.hasRewrite && a.id !== currentId && !alreadyPlayed.has(a.id));
  const unread = pool.filter((a) => !a.isRead);
  const base = unread.length ? unread : pool;
  const shuffled = [...base];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

async function continueWithRandomRewrite(prevId: string): Promise<void> {
  const seq = sessionSeq;
  continuingNext.set(true);
  const followUi = activeArticle()?.id === prevId;
  const candidates = pickRewriteCandidates(articles(), prevId, played).slice(0, 4);
  for (const cand of candidates) {
    try {
      const { article } = await sipApi.getArticle(cand.id);
      if (seq !== sessionSeq) return;
      if (!sipTts.isOwner(ARTICLE_TTS_OWNER)) {
        continuingNext.set(false);
        return;
      }
      if (!article?.rewriteBody?.trim()) {
        played.add(cand.id);
        continue;
      }
      const profile = resolveActiveTtsProfile();
      const sentences = rewriteSpeechSentences(article, profile.engine);
      if (!sentences.length) {
        played.add(cand.id);
        continue;
      }
      if (followUi && activeArticle()?.id === prevId) {
        void openArticle(article.id);
      }
      notify(`接着读：${article.rewriteTitle || article.titleZh || article.title}`);
      startArticleSpeech({
        article,
        sentences,
        profile,
        progressKey: `article:${article.id}:rewrite`,
        fingerprint: speechFingerprint(sentences.join("\n")),
      });
      return;
    } catch {
      played.add(cand.id);
    }
  }
  if (seq !== sessionSeq) return;
  notify("当前列表没有更多可续播的大白话讲解了");
  stopArticleSpeech();
}

/** Skips the rest of the current article and jumps to a random next 大白话讲解. */
export function playNextRewriteNow(): void {
  const cur = readingArticle();
  if (!cur || !sipTts.isOwner(ARTICLE_TTS_OWNER)) return;
  sessionSeq++;
  sipTts.pause();
  void continueWithRandomRewrite(cur.id);
}
