/**
 * [INPUT]: depends on t from ./i18n for locale-aware relative time labels
 * [OUTPUT]: exports relative time, duration, timestamp formatting, isEpisodeWatched (matching subcast-core IS_WATCHED_SQL), YouTube URL helpers, and social/media URL classifiers (incl. Pinterest/Mastodon/Reddit/GitHub/Substack/V2EX)
 * [POS]: Pure formatting utility module used by stream rows, media players, and transcript views
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { t } from "./i18n";

export function formatRelativeTime(tsMs?: number | null): string {
  if (!tsMs || tsMs <= 0) return "";
  // Normalize seconds vs milliseconds
  const ms = tsMs < 1e12 ? tsMs * 1000 : tsMs;
  const diffSec = Math.floor((Date.now() - ms) / 1000);
  if (diffSec >= -300) {
    if (diffSec < 60) return t("time.justNow");
    if (diffSec < 3600) return t("time.minutesAgo", { n: Math.floor(diffSec / 60) });
    if (diffSec < 86400) return t("time.hoursAgo", { n: Math.floor(diffSec / 3600) });
    if (diffSec < 86400 * 7) return t("time.daysAgo", { n: Math.floor(diffSec / 86400) });
  }
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const nowY = new Date().getFullYear();
  return y === nowY ? `${m}-${day}` : `${y}-${m}-${day}`;
}

export function formatDuration(seconds?: number | null): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** Always returns a formatted playback clock (e.g. "00:00") even at 0 seconds. */
export function formatClock(seconds?: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "00:00";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function parseTimestampToSeconds(label: string): number | null {
  const clean = label.trim();
  if (!/^\d{1,3}:\d{2}(?::\d{2})?$/.test(clean)) return null;
  const parts = clean.split(":").map((n) => Number(n));
  if (parts.some((n) => !Number.isInteger(n) || n < 0)) return null;
  if (parts.length === 2) {
    const [m, s] = parts;
    if (s >= 60) return null;
    return m * 60 + s;
  }
  if (parts.length === 3) {
    const [h, m, s] = parts;
    if (m >= 60 || s >= 60) return null;
    return h * 3600 + m * 60 + s;
  }
  return null;
}

/** Extracts all unique [MM:SS] or [HH:MM:SS] timestamp anchors from AI Guide / AI Q&A text. */
export function extractTimestamps(text: string): { label: string; seconds: number }[] {
  const seen = new Set<string>();
  const out: { label: string; seconds: number }[] = [];
  const re = /\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const label = match[1];
    if (seen.has(label)) continue;
    const sec = parseTimestampToSeconds(label);
    if (sec !== null) {
      seen.add(label);
      out.push({ label, seconds: sec });
    }
    if (out.length >= 16) break;
  }
  return out;
}

/** Returns true when user input looks like a URL, share snippet containing http(s) URL, RSS address, or @handle rather than a search keyword. */
export function looksLikeLink(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  if (/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%\uFF1F\uFF06]+/i.test(trimmed)) return true;
  const s = trimmed;
  if (/\s/.test(s)) return false;
  const low = s.toLowerCase();
  if (
    low.startsWith("http://") ||
    low.startsWith("https://") ||
    low.startsWith("feed://") ||
    low.startsWith("podcast://") ||
    low.startsWith("itpc://") ||
    low.startsWith("x:") ||
    low.startsWith("twitter:") ||
    low.startsWith("weibo:") ||
    low.startsWith("wb:") ||
    low.startsWith("bsky:") ||
    low.startsWith("bluesky:") ||
    low.startsWith("jike:") ||
    low.startsWith("jike://") ||
    low.startsWith("zhihu:") ||
    low.startsWith("reddit:") ||
    low.startsWith("r/") ||
    low.startsWith("github:") ||
    low.startsWith("hn:") ||
    low.startsWith("v2ex:") ||
    low.startsWith("xhs:") ||
    low.startsWith("threads:") ||
    low.startsWith("bili:") ||
    s.startsWith("@")
  ) {
    return true;
  }
  // Domain-like patterns such as "weekly.tw93.fun/rss.xml" or "youtube.com/@lexfridman"
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(s);
}

function isMastodonProfileUrl(s: string): boolean {
  const m = s.match(/^https?:\/\/([a-z0-9.-]+\.[a-z]{2,})\/@[^/\s?]+(?:\.rss)?\/?$/i);
  if (!m) return false;
  const host = m[1].toLowerCase();
  return !(
    host.includes("youtube.com") ||
    host.includes("youtu.be") ||
    host.includes("tiktok.com") ||
    host.includes("medium.com") ||
    host.includes("threads.net") ||
    host.includes("threads.com") ||
    host.includes("substack.com")
  );
}

export function isPinterestFeed(input: string): boolean {
  const match = input.trim().match(/^(?:https?:\/\/)?(?:www\.)?pinterest\.com\/([a-z0-9_]+)(?:\/([^/?#]+))?\/?(?:[?#]\S*)?$/i);
  if (!match || /^(pin|ideas|search|today|explore|settings|login|business|categories|shopping|videos|home|signup|boards|topics|discover)$/i.test(match[1])) return false;
  if (!match[2] || match[2] === "feed.rss") return true;
  try {
    const board = decodeURIComponent(match[2].replace(/\.rss$/, ""));
    return !board.startsWith("_") && board.toLowerCase() !== "feed" && /^[\p{L}\p{N}_-]+$/u.test(board);
  } catch {
    return false;
  }
}

export function isLikelySocialUrl(input: string): boolean {
  const s = input.trim().toLowerCase();
  return (
    s.startsWith("x:") ||
    s.startsWith("twitter:") ||
    s.startsWith("weibo:") ||
    s.startsWith("wb:") ||
    s.startsWith("bsky:") ||
    s.startsWith("bluesky:") ||
    s.startsWith("jike:") ||
    s.startsWith("jike://") ||
    s.startsWith("zhihu:") ||
    s.startsWith("reddit:") ||
    s.startsWith("r/") ||
    s.startsWith("github:") ||
    s.startsWith("hn:") ||
    s.startsWith("v2ex:") ||
    s.startsWith("xhs:") ||
    s.startsWith("threads:") ||
    s.startsWith("tg:") ||
    s.startsWith("telegram:") ||
    s.startsWith("medium:") ||
    s.startsWith("gnews:") ||
    s.startsWith("googlenews:") ||
    s.startsWith("bili:") ||
    /^@[^/\s@]+@[^/\s@]+\.[^/\s@]+/.test(s) ||
    isMastodonProfileUrl(s) ||
    s.includes("x.com/") ||
    s.includes("twitter.com/") ||
    s.includes("weibo.com/") ||
    s.includes("m.weibo.cn/") ||
    isPinterestFeed(s) ||
    s.includes("bsky.app/profile/") ||
    s.includes("okjike.com/") ||
    s.includes("zhihu.com/") ||
    s.includes("zhuanlan.zhihu.com/") ||
    s.includes("reddit.com/") ||
    s.includes("github.com/") ||
    s.includes("news.ycombinator.com") ||
    s.includes("v2ex.com") ||
    s.includes(".substack.com") ||
    s.includes("xiaohongshu.com/") ||
    s.includes("xhslink.com/") ||
    s.includes("threads.net/") ||
    s.includes("threads.com/") ||
    s.includes("t.me/") ||
    s.includes("telegram.me/") ||
    s.includes("medium.com/@")
  );
}

export function isLikelyMediaUrl(input: string): boolean {
  const s = input.trim().toLowerCase();
  if (isLikelySocialUrl(s)) return false;
  return (
    s.includes("youtube.com") ||
    s.includes("youtu.be") ||
    s.includes("bilibili.com") ||
    s.includes("b23.tv") ||
    /^bv[0-9a-z]{10}$/i.test(s) ||
    s.includes("ted.com/talks/") ||
    s.includes("ted.com/topics/") ||
    s.startsWith("ted:") ||
    s.includes("podcasts.apple.com") ||
    s.includes("xiaoyuzhoufm.com") ||
    s.includes("xyzfm.space") ||
    s.includes("feeds.megaphone.fm") ||
    s.includes("anchor.fm") ||
    s.includes("fireside.fm") ||
    s.includes("transistor.fm") ||
    s.includes("buzzsprout.com") ||
    s.includes("simplecast.com") ||
    s.includes("libsyn.com") ||
    s.includes("podbean.com") ||
    s.includes("ximalaya.com") ||
    s.includes("typlog.com") ||
    s.includes("firstory.me") ||
    s.includes("acast.com") ||
    s.includes("castbox.fm") ||
    s.includes("omnycontent.com") ||
    s.includes("audioboom.com")
  );
}

export interface ClassifiedClipboardUrl {
  url: string;
  kind: "single_post" | "social_profile" | "media" | "article";
  platform?: string;
  label: string;
}

/**
 * Classifies a pasted or copied URL so global Cmd+V and Magic Clipboard can route
 * single posts straight into ArticleReader and profiles/repos into Discover/Subscribe.
 */
export function normalizePastedUrl(raw: string): string {
  if (isPinterestFeed(raw)) return raw.trim();
  const match = raw.match(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%\uFF1F\uFF06]+/i);
  if (!match) return "";
  return match[0]
    .replace(/[，。！,.)\]》]+$/, "")
    .replace(/？/g, "?")
    .replace(/＆/g, "&");
}

export function classifyClipboardUrl(raw: string): ClassifiedClipboardUrl | null {
  const s = normalizePastedUrl(raw);
  if (!/^https?:\/\/\S+$/i.test(s)) return null;
  const low = s.toLowerCase();

  if (/(?:x\.com|twitter\.com)\/[^/]+\/status\/\d+/i.test(s)) {
    return { url: s, kind: "single_post", platform: "x", label: "X 推文" };
  }
  if (/zhihu\.com\/(?:question\/\d+\/)?answer\/\d+/i.test(s)) {
    return { url: s, kind: "single_post", platform: "zhihu", label: "知乎回答" };
  }
  if (/(?:zhuanlan\.)?zhihu\.com\/p\/\d+/i.test(s)) {
    return { url: s, kind: "single_post", platform: "zhihu", label: "知乎专栏文章" };
  }
  if (/zhihu\.com\/pin\/\d+/i.test(s)) {
    return { url: s, kind: "single_post", platform: "zhihu", label: "知乎想法" };
  }
  if (/xiaohongshu\.com\/(?:explore|discovery\/item)\/[a-z0-9]+/i.test(s) || /xhslink\.com\//i.test(s)) {
    return { url: s, kind: "single_post", platform: "xiaohongshu", label: "小红书笔记" };
  }
  if (/reddit\.com\/r\/[^/]+\/comments\//i.test(s)) {
    return { url: s, kind: "single_post", platform: "reddit", label: "Reddit 讨论" };
  }
  if (/news\.ycombinator\.com\/item\?id=\d+/i.test(s)) {
    return { url: s, kind: "single_post", platform: "hn", label: "Hacker News 讨论" };
  }
  if (/v2ex\.com\/t\/\d+/i.test(s)) {
    return { url: s, kind: "single_post", platform: "v2ex", label: "V2EX 帖子" };
  }
  if (/bsky\.app\/profile\/[^/]+\/post\//i.test(s)) {
    return { url: s, kind: "single_post", platform: "bluesky", label: "Bluesky 动态" };
  }
  if (/okjike\.com\/originalPosts?\//i.test(s)) {
    return { url: s, kind: "single_post", platform: "jike", label: "即刻动态" };
  }
  if (
    /m\.weibo\.cn\/(?:detail|status)\//i.test(s) ||
    /weibo\.com\/detail\//i.test(s) ||
    /weibo\.com\/\d+\/(?!profile\b|home\b|fans\b|follow\b)[A-Za-z0-9]+/i.test(s)
  ) {
    return { url: s, kind: "single_post", platform: "weibo", label: "微博动态" };
  }
  if (low.includes("mp.weixin.qq.com/s")) {
    return { url: s, kind: "article", label: "公众号文章" };
  }
  if (/ted\.com\/talks\/[a-z0-9][a-z0-9_-]{2,}/i.test(s)) {
    return { url: s, kind: "media", platform: "ted", label: "TED 演讲" };
  }
  if (/ted\.com\/topics\/[a-z0-9][a-z0-9_+-]*/i.test(s)) {
    return { url: s, kind: "media", platform: "ted", label: "TED 主题" };
  }
  if (isLikelyMediaUrl(s)) {
    return { url: s, kind: "media", label: "播客 / 视频频道" };
  }
  if (isLikelySocialUrl(s)) {
    if (isPinterestFeed(s)) return { url: s, kind: "social_profile", platform: "pinterest", label: "Pinterest" };
    if (low.includes("github.com/")) return { url: s, kind: "social_profile", platform: "github", label: "GitHub 仓库 / 开发者" };
    if (low.includes("reddit.com/")) return { url: s, kind: "social_profile", platform: "reddit", label: "Reddit 社区" };
    if (low.includes("zhihu.com") || low.startsWith("zhihu:")) {
      return {
        url: s,
        kind: "social_profile",
        platform: "zhihu",
        label: /zhihu\.com\/column\/|zhuanlan\.zhihu\.com\/|^zhihu:(?:column|zhuanlan):/i.test(s)
          ? "知乎专栏"
          : "知乎主页",
      };
    }
    if (low.includes("okjike.com")) {
      return {
        url: s,
        kind: "social_profile",
        platform: "jike",
        label: /okjike\.com\/topics?\//i.test(s) ? "即刻圈子" : "即刻主页",
      };
    }
    if (low.includes("weibo.") || low.startsWith("weibo:") || low.startsWith("wb:")) {
      return {
        url: s,
        kind: "social_profile",
        platform: "weibo",
        label: /\/p\/100808|containerid=(?:1022:)?100808|^wb:(?:topic|chaohua):|^weibo:(?:topic|chaohua):/i.test(s)
          ? "微博超话"
          : "微博主页",
      };
    }
    if (low.includes("x.com") || low.includes("twitter.com")) return { url: s, kind: "social_profile", platform: "x", label: "X 博主" };
    if (low.includes("t.me/") || low.includes("telegram.me/") || low.startsWith("tg:") || low.startsWith("telegram:")) {
      return { url: s, kind: "social_profile", platform: "telegram", label: "Telegram 频道" };
    }
    if (low.includes("medium.com/@") || low.startsWith("medium:")) {
      return { url: s, kind: "social_profile", platform: "medium", label: "Medium 作者" };
    }
    if (low.startsWith("gnews:") || low.startsWith("googlenews:")) {
      return { url: s, kind: "social_profile", platform: "google_news", label: "Google News 主题" };
    }
    if (isMastodonProfileUrl(s)) return { url: s, kind: "social_profile", platform: "mastodon", label: "Mastodon 账号" };
    return { url: s, kind: "social_profile", label: "社交主页" };
  }
  return null;
}

/**
 * Mirrors subcast-core's IS_WATCHED_SQL predicate so UI unread filters and sidebar
 * unplayed badges stay strictly consistent.
 */
export function isEpisodeWatched(ep: {
  progress?: number | null;
  duration?: number | null;
  watchedOverride?: string | null;
}): boolean {
  if (ep.watchedOverride === "done") return true;
  if (ep.watchedOverride === "unseen") return false;
  const dur = ep.duration ?? 0;
  const prog = ep.progress ?? 0;
  if (dur <= 0) return false;
  return prog >= dur * 0.95 || (dur > 300 && dur - prog <= 90);
}
