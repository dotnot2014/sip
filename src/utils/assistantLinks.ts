/**
 * [INPUT]: depends on types (AssistantMessage, DiscoverPreviewTarget, MediaEpisode) and format helpers (formatClock, parseTimestampToSeconds)
 * [OUTPUT]: 识别本地剪藏引用、可原地播放的播客时间戳链接与单期/多期上下文时间戳绑定，生成短 sip:// 预览或播放链接与悬停提示。exports isRawFeedUrl, ClassifiedAssistantLink, AssistantMediaEpisodeRef, AssistantMediaTimestampContext, resolveAssistantMessageMediaContext, classifyAssistantLink, PreparedAssistantLink, PreparedAssistantMarkdown, PrepareAssistantMarkdownOptions, prepareAssistantMarkdown — routes assistant markdown/card links and podcast timestamps to Sip's native in-app readers, PreviewDrawer, and MediaMiniPlayer
 * [POS]: Pure link classification helper shared by LearningAssistantView, AssistantConversation, and tests
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { AssistantMessage, DiscoverPreviewTarget, MediaEpisode } from "../types";
import { formatClock, parseTimestampToSeconds } from "./format";

export type ClassifiedAssistantLink =
  | { type: "open"; kind: "article" | "media" | "book" | "highlight"; id: string }
  | { type: "play_media"; id: string; seconds: number; label: string }
  | { type: "preview"; target: DiscoverPreviewTarget }
  | { type: "discover_book"; query: string }
  | { type: "web_article"; url: string; title: string }
  | { type: "ignore" };

export interface AssistantMediaEpisodeRef {
  id: string;
  title?: string;
  durationSec?: number | null;
}

export interface AssistantMediaTimestampContext {
  defaultEpisode?: AssistantMediaEpisodeRef | null;
  knownEpisodes?: Record<string, AssistantMediaEpisodeRef>;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseQueryParams(queryStr: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!queryStr) return out;
  for (const pair of queryStr.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const k = safeDecode(pair.slice(0, eq).replace(/\+/g, " "));
    const v = safeDecode(pair.slice(eq + 1).replace(/\+/g, " "));
    out[k] = v;
  }
  return out;
}

function parseUrlParts(raw: string): { host: string; path: string; lower: string } {
  const m = raw.match(/^https?:\/\/([^/?#]+)([^?#]*)/i);
  const host = (m?.[1] ?? "").toLowerCase().replace(/^www\./, "");
  const path = (m?.[2] ?? "").toLowerCase();
  return { host, path, lower: raw.toLowerCase() };
}

/** True when a URL points to a raw RSS / Atom / XML / RSSHub feed rather than a human-readable page. */
export function isRawFeedUrl(rawUrl: string): boolean {
  const clean = (rawUrl || "").trim();
  if (!clean.startsWith("http://") && !clean.startsWith("https://")) return false;
  const { host, path, lower } = parseUrlParts(clean);

  if (
    host === "feedburner.com" ||
    host.endsWith(".feedburner.com") ||
    host.startsWith("feeds.") ||
    host.startsWith("feed.") ||
    host.startsWith("rss.") ||
    host.includes("rsshub") ||
    host.includes("anyfeeder") ||
    host.includes("xyzrank") ||
    host.includes("wechat2rss") ||
    host.includes("weread2rss") ||
    host.includes("bestblogs") ||
    host.includes("feedx.")
  ) {
    return true;
  }

  if (
    path.endsWith(".xml") ||
    path.endsWith(".rss") ||
    path.endsWith(".atom") ||
    path === "/feed" ||
    path.startsWith("/feed/") ||
    path.endsWith("/feed") ||
    path.endsWith("/feed/") ||
    path === "/rss" ||
    path.startsWith("/rss/") ||
    path.endsWith("/rss") ||
    path.endsWith("/rss/") ||
    path === "/atom" ||
    path.endsWith("/atom") ||
    path.endsWith("/feed.json") ||
    path.endsWith("/rss.json") ||
    path.endsWith("/rss.php") ||
    path.endsWith("/feed.php") ||
    path.includes("/feeds/") ||
    lower.includes("format=rss") ||
    lower.includes("format=atom") ||
    lower.includes("format=xml") ||
    lower.includes("feed=rss") ||
    lower.includes("feed=atom") ||
    lower.includes("type=rss") ||
    lower.includes("type=atom") ||
    (host.endsWith("substack.com") && path.includes("/feed"))
  ) {
    return true;
  }

  return false;
}

function isMediaUrl(host: string, path: string): boolean {
  if (
    host === "youtube.com" ||
    host === "m.youtube.com" ||
    host === "youtu.be" ||
    host === "music.youtube.com" ||
    host === "bilibili.com" ||
    host === "m.bilibili.com" ||
    host === "b23.tv" ||
    host === "xiaoyuzhoufm.com" ||
    host.endsWith(".xiaoyuzhoufm.com") ||
    host === "podcasts.apple.com" ||
    host === "ted.com" ||
    host === "overcast.fm" ||
    host === "pocketcasts.com" ||
    host.endsWith(".pocketcasts.com")
  ) {
    return true;
  }
  if (host === "open.spotify.com" && (path.startsWith("/show/") || path.startsWith("/episode/"))) {
    return true;
  }
  return false;
}

function isSocialProfileUrl(host: string, path: string): boolean {
  const cleanPath = path.replace(/\/+$/, "");
  if (!cleanPath || cleanPath === "/") return false;

  if (host === "x.com" || host === "twitter.com") {
    if (cleanPath.includes("/status/") || cleanPath.includes("/i/")) return false;
    const segs = cleanPath.split("/").filter(Boolean);
    return segs.length === 1 && !["home", "explore", "search", "notifications", "messages", "settings", "compose"].includes(segs[0]!);
  }
  if (host === "weibo.com" || host === "m.weibo.cn") {
    return cleanPath.startsWith("/u/") || cleanPath.startsWith("/n/");
  }
  if (host === "zhihu.com") {
    return cleanPath.startsWith("/people/") || cleanPath.startsWith("/column/") || cleanPath.startsWith("/org/");
  }
  if (host === "web.okjike.com" || host === "okjike.com") {
    return cleanPath.startsWith("/u/");
  }
  if (host === "bsky.app") {
    return cleanPath.startsWith("/profile/") && !cleanPath.includes("/post/");
  }
  if (host === "xiaohongshu.com") {
    return cleanPath.startsWith("/user/profile/");
  }
  if (host === "threads.net" || host === "threads.com") {
    const segs = cleanPath.split("/").filter(Boolean);
    return segs.length === 1 && segs[0]!.startsWith("@");
  }
  if (host === "t.me" || host === "telegram.me") {
    const segs = cleanPath.split("/").filter(Boolean);
    return segs.length === 1 || (segs.length === 2 && segs[0] === "s");
  }
  if (host === "medium.com") {
    const segs = cleanPath.split("/").filter(Boolean);
    return segs.length === 1 && segs[0]!.startsWith("@");
  }
  if (host === "reddit.com") {
    return cleanPath.startsWith("/r/") && !cleanPath.includes("/comments/");
  }
  return false;
}

function parseTimeParam(raw: string | undefined): number | null {
  if (!raw) return null;
  const clean = raw.trim();
  if (!clean) return null;
  if (/^\d+(?:\.\d+)?$/.test(clean)) {
    const n = Number(clean);
    if (Number.isFinite(n) && n >= 0) return Math.floor(n);
    return null;
  }
  return parseTimestampToSeconds(clean);
}

/**
 * Classifies links clicked inside Learning Assistant Markdown or recommendation cards
 * so every article, RSS feed, podcast, YouTube channel, social profile, or book opens
 * inside Sip's native preview/reader UI, and podcast timestamps play in-place.
 */
export function classifyAssistantLink(
  rawUrl: string,
  fallbackTitle?: string
): ClassifiedAssistantLink {
  const clean = (rawUrl || "").trim();
  const title = (fallbackTitle || "").trim();
  if (!clean) return { type: "ignore" };

  if (clean.startsWith("sip://play/")) {
    const rest = clean.slice("sip://play/".length);
    const qIdx = rest.indexOf("?");
    const pathPart = qIdx >= 0 ? rest.slice(0, qIdx) : rest;
    const queryStr = qIdx >= 0 ? rest.slice(qIdx + 1).split("#")[0] ?? "" : "";
    const slashIdx = pathPart.indexOf("/");
    if (slashIdx <= 0) return { type: "ignore" };
    const rawKind = pathPart.slice(0, slashIdx).toLowerCase();
    const id = safeDecode(pathPart.slice(slashIdx + 1));
    if (!id || (rawKind !== "media" && rawKind !== "episode")) return { type: "ignore" };
    const params = parseQueryParams(queryStr);
    const sec = parseTimeParam(params.t ?? params.time ?? params.start);
    if (sec === null) return { type: "open", kind: "media", id };
    return { type: "play_media", id, seconds: sec, label: title || formatClock(sec) };
  }

  if (clean.startsWith("sip://open/")) {
    const rest = clean.slice("sip://open/".length);
    const slashIdx = rest.indexOf("/");
    if (slashIdx <= 0) return { type: "ignore" };
    const rawKind = rest.slice(0, slashIdx).toLowerCase();
    const afterKind = rest.slice(slashIdx + 1);
    if (rawKind === "media" || rawKind === "episode") {
      const hashIdx = afterKind.indexOf("#");
      const beforeHash = hashIdx >= 0 ? afterKind.slice(0, hashIdx) : afterKind;
      const hashPart = hashIdx >= 0 ? afterKind.slice(hashIdx + 1) : "";
      const qIdx = beforeHash.indexOf("?");
      const rawId = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash;
      const queryStr = qIdx >= 0 ? beforeHash.slice(qIdx + 1) : "";
      const id = safeDecode(rawId);
      if (!id) return { type: "ignore" };
      const params = parseQueryParams(queryStr);
      const hashParams = hashPart.includes("=") ? parseQueryParams(hashPart) : {};
      const sec = parseTimeParam(params.t ?? params.time ?? params.start ?? hashParams.t);
      if (sec !== null) {
        return { type: "play_media", id, seconds: sec, label: title || formatClock(sec) };
      }
      return { type: "open", kind: "media", id };
    }
    const id = safeDecode(afterKind);
    if (!id) return { type: "ignore" };
    if (["article", "obsidian", "web_clip"].includes(rawKind)) return { type: "open", kind: "article", id };
    if (rawKind === "book") return { type: "open", kind: "book", id };
    if (rawKind === "highlight") return { type: "open", kind: "highlight", id };
    return { type: "ignore" };
  }

  if (clean.startsWith("sip://preview/")) {
    const rest = clean.slice("sip://preview/".length);
    const qIdx = rest.indexOf("?");
    const kind = (qIdx >= 0 ? rest.slice(0, qIdx) : rest).toLowerCase();
    const params = qIdx >= 0 ? parseQueryParams(rest.slice(qIdx + 1)) : {};
    const targetUrl = (params.url || "").trim();
    const targetTitle = (params.title || title).trim();

    if (kind === "rss" && targetUrl) {
      return {
        type: "preview",
        target: { kind: "rss", url: targetUrl, title: targetTitle || "RSS 预览" },
      };
    }
    if (kind === "media" && targetUrl) {
      return {
        type: "preview",
        target: { kind: "media", input: targetUrl, title: targetTitle || "节目预览" },
      };
    }
    if (kind === "social" && targetUrl) {
      return {
        type: "preview",
        target: { kind: "social", input: targetUrl, title: targetTitle || "账号预览" },
      };
    }
    if (kind === "book") {
      return { type: "discover_book", query: targetTitle };
    }
    return { type: "ignore" };
  }

  if (clean.startsWith("http://") || clean.startsWith("https://")) {
    const { host, path } = parseUrlParts(clean);
    if (isMediaUrl(host, path)) {
      return {
        type: "preview",
        target: { kind: "media", input: clean, title: title || host },
      };
    }
    if (isRawFeedUrl(clean)) {
      return {
        type: "preview",
        target: { kind: "rss", url: clean, title: title || host },
      };
    }
    if (isSocialProfileUrl(host, path)) {
      return {
        type: "preview",
        target: { kind: "social", input: clean, title: title || host },
      };
    }
    return {
      type: "web_article",
      url: clean,
      title: title || host || "网页预览",
    };
  }

  return { type: "ignore" };
}

export type ActiveClassifiedAssistantLink = Exclude<ClassifiedAssistantLink, { type: "ignore" }>;

export interface PreparedAssistantLink {
  href: string;
  rawUrl: string;
  title: string;
  copyUrl: string;
  classified: ActiveClassifiedAssistantLink;
}

export interface PreparedAssistantMarkdown {
  markdown: string;
  links: Map<string, PreparedAssistantLink>;
}

export interface PrepareAssistantMarkdownOptions {
  streaming?: boolean;
  bareFeedLabel?: string;
  formatHint?: (classified: ActiveClassifiedAssistantLink, title: string) => string;
  mediaContext?: AssistantMediaTimestampContext;
}

const SIP_MEDIA_LINK_RE = /sip:\/\/(?:open|play)\/(?:media|episode)\/([^/?#)"'\s<>]+)/gi;
const INLINE_TS_CODE_RE = /^\s*(\d{1,3}:\d{2}(?::\d{2})?)(?:\s*[–—\-~～]\s*(\d{1,3}:\d{2}(?::\d{2})?))?\s*$/;
const PLAIN_TS_RE = /(?<![\dA-Za-z:/])(\d{1,3}:\d{2}(?::\d{2})?)(?:\s*[–—\-~～]\s*(\d{1,3}:\d{2}(?::\d{2})?))?(?![\dA-Za-z:])/g;
const DATE_PREFIX_RE = /(?:\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?|\d{1,2}[-/月]\d{1,2}日?)\s*$/;

function extractMessageMediaRefs(
  msg: Pick<AssistantMessage, "content" | "picks" | "refs">
): AssistantMediaEpisodeRef[] {
  const refs = new Map<string, AssistantMediaEpisodeRef>();
  for (const p of msg.picks ?? []) {
    const kind = (p.kind || "").toLowerCase();
    if (!p.isExternal && (kind === "media" || kind === "episode") && p.id) {
      refs.set(p.id, {
        id: p.id,
        title: p.titleZh?.trim() || p.title?.trim() || undefined,
        durationSec: p.durationSec ?? null,
      });
    }
  }
  for (const r of msg.refs ?? []) {
    const kind = (r.kind || "").toLowerCase();
    if (!r.isExternal && r.inLibrary && kind === "media" && r.id) {
      const existing = refs.get(r.id);
      refs.set(r.id, {
        id: r.id,
        title: r.titleZh?.trim() || r.title?.trim() || existing?.title,
        durationSec: r.durationSec ?? existing?.durationSec ?? null,
      });
    }
  }
  const content = msg.content || "";
  if (content.includes("sip://")) {
    SIP_MEDIA_LINK_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = SIP_MEDIA_LINK_RE.exec(content)) !== null) {
      const id = safeDecode(m[1] ?? "").trim();
      if (id && !refs.has(id)) {
        refs.set(id, { id });
      }
    }
  }
  return Array.from(refs.values());
}

/**
 * Resolves which local media episode(s) an assistant message refers to so timestamps
 * like `` `11:48` `` or `（05:12–20:32）` bind safely to the right podcast.
 */
export function resolveAssistantMessageMediaContext(
  messages: readonly Pick<AssistantMessage, "role" | "content" | "picks" | "refs">[],
  index: number,
  libraryEpisodes?: readonly Pick<MediaEpisode, "id" | "title" | "duration">[],
  streamingContent?: string
): AssistantMediaTimestampContext {
  const knownEpisodes: Record<string, AssistantMediaEpisodeRef> = {};
  for (const ep of libraryEpisodes ?? []) {
    if (!ep.id) continue;
    knownEpisodes[ep.id] = {
      id: ep.id,
      title: ep.title?.trim() || undefined,
      durationSec: ep.duration ?? null,
    };
  }
  for (const m of messages) {
    for (const p of m.picks ?? []) {
      const kind = (p.kind || "").toLowerCase();
      if (!p.isExternal && (kind === "media" || kind === "episode") && p.id) {
        const existing = knownEpisodes[p.id];
        knownEpisodes[p.id] = {
          id: p.id,
          title: p.titleZh?.trim() || p.title?.trim() || existing?.title,
          durationSec: p.durationSec ?? existing?.durationSec ?? null,
        };
      }
    }
    for (const r of m.refs ?? []) {
      const kind = (r.kind || "").toLowerCase();
      if (!r.isExternal && r.inLibrary && kind === "media" && r.id) {
        const existing = knownEpisodes[r.id];
        knownEpisodes[r.id] = {
          id: r.id,
          title: r.titleZh?.trim() || r.title?.trim() || existing?.title,
          durationSec: r.durationSec ?? existing?.durationSec ?? null,
        };
      }
    }
  }

  const enrich = (ref: AssistantMediaEpisodeRef): AssistantMediaEpisodeRef => {
    const known = knownEpisodes[ref.id];
    if (!known) return ref;
    return {
      id: ref.id,
      title: ref.title || known.title,
      durationSec: ref.durationSec ?? known.durationSec ?? null,
    };
  };

  const targetMsg: Pick<AssistantMessage, "role" | "content" | "picks"> =
    streamingContent !== undefined
      ? { role: "assistant", content: streamingContent }
      : (messages[index] ?? { role: "assistant", content: "" });

  const ownRefs = extractMessageMediaRefs(targetMsg);
  if (ownRefs.length === 1) {
    return { defaultEpisode: enrich(ownRefs[0]!), knownEpisodes };
  }
  if (ownRefs.length >= 2) {
    return { defaultEpisode: null, knownEpisodes };
  }

  // Inherit from preceding assistant turn (up to 4 preceding messages / 2 assistant turns)
  let checkedAssistantTurns = 0;
  for (let i = Math.min(index - 1, messages.length - 1); i >= 0 && index - i <= 4 && checkedAssistantTurns < 2; i--) {
    const prev = messages[i];
    if (!prev || prev.role !== "assistant") continue;
    checkedAssistantTurns += 1;
    const prevRefs = extractMessageMediaRefs(prev);
    if (prevRefs.length === 1) {
      return { defaultEpisode: enrich(prevRefs[0]!), knownEpisodes };
    }
    if (prevRefs.length >= 2) {
      break;
    }
    const hasNonMediaPicks = Boolean(
      prev.picks?.some((p) => {
        const kind = (p.kind || "").toLowerCase();
        return !p.isExternal && kind !== "media" && kind !== "episode";
      })
    );
    if (hasNonMediaPicks) break;
  }

  // Fallback: match unique library episode title quoted in 《title》 or 「title」
  if (libraryEpisodes?.length) {
    const prevUser =
      index > 0 && messages[index - 1]?.role === "user" ? (messages[index - 1]?.content ?? "") : "";
    const haystack = `${targetMsg.content || ""}\n${prevUser}`;
    const quoted = new Set<string>();
    const quoteRe = /[《「]([^》」\n]{2,80})[》」]/g;
    let qm: RegExpExecArray | null;
    while ((qm = quoteRe.exec(haystack)) !== null) {
      const normalized = (qm[1] ?? "").trim().toLowerCase();
      if (normalized.length >= 2) quoted.add(normalized);
    }
    if (quoted.size > 0) {
      const matched: AssistantMediaEpisodeRef[] = [];
      for (const ep of libraryEpisodes) {
        const epTitle = (ep.title || "").trim().toLowerCase();
        if (epTitle.length >= 2 && quoted.has(epTitle)) {
          matched.push(enrich({ id: ep.id, title: ep.title, durationSec: ep.duration ?? null }));
        }
      }
      if (matched.length === 1) {
        return { defaultEpisode: matched[0]!, knownEpisodes };
      }
    }
  }

  return { defaultEpisode: null, knownEpisodes };
}

function validateTimestampRange(
  startLabel: string,
  endLabel: string | undefined,
  episode: AssistantMediaEpisodeRef
): number | null {
  const startSec = parseTimestampToSeconds(startLabel);
  if (startSec === null) return null;
  const maxDur =
    typeof episode.durationSec === "number" && Number.isFinite(episode.durationSec) && episode.durationSec > 0
      ? episode.durationSec + 60
      : null;
  if (maxDur !== null && startSec > maxDur) return null;
  if (endLabel) {
    const endSec = parseTimestampToSeconds(endLabel);
    if (endSec === null || endSec < startSec) return null;
    if (maxDur !== null && endSec > maxDur) return null;
  }
  return startSec;
}

const FENCE_LINE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const CJK_STOP_CLASS = "\\s<>`\"'()[\\]\\u2E80-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF，。；：！？、）】」』》";
const BARE_URL_RE = new RegExp(`(?:https?:\\/\\/|sip:\\/\\/)[^${CJK_STOP_CLASS}]+`, "g");

function cleanMarkdownLinkLabel(label: string): string {
  let s = label.trim();
  while (s) {
    if (s.startsWith("**") && s.endsWith("**") && s.length > 4) {
      s = s.slice(2, -2).trim();
    } else if (s.startsWith("*") && s.endsWith("*") && s.length > 2) {
      s = s.slice(1, -1).trim();
    } else if (s.startsWith("`") && s.endsWith("`") && s.length > 2) {
      s = s.slice(1, -1).trim();
    } else {
      break;
    }
  }
  return s;
}

function escapeMarkdownTitle(title: string): string {
  return title
    .replace(/\r?\n/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .trim();
}

function defaultFormatHint(classified: ActiveClassifiedAssistantLink, title: string): string {
  if (classified.type === "preview") {
    if (classified.target.kind === "media") return `在 Sip 内预览节目 · ${title}`;
    if (classified.target.kind === "social") return `在 Sip 内预览账号 · ${title}`;
    return `在 Sip 内预览订阅源 · ${title}`;
  }
  if (classified.type === "discover_book") return `在 Sip 内查找电子书 · ${title}`;
  if (classified.type === "open") {
    if (classified.kind === "media") return `在 Sip 内打开节目 · ${title}`;
    if (classified.kind === "book") return `在 Sip 内打开电子书 · ${title}`;
    if (classified.kind === "highlight") return `在 Sip 内定位划线 · ${title}`;
    return `在 Sip 内阅读文章 · ${title}`;
  }
  if (classified.type === "play_media") {
    const time = formatClock(classified.seconds);
    return title ? `在当前页播放 ${time} · ${title}` : `在当前页播放 ${time}`;
  }
  return `在 Sip 内预览正文 · ${title}`;
}

function trimTrailingAsciiPunct(url: string): { url: string; trailing: string } {
  let end = url.length;
  while (end > 0 && ".,;:!?".includes(url[end - 1]!)) {
    end -= 1;
  }
  return { url: url.slice(0, end), trailing: url.slice(end) };
}

function defaultBareLabel(
  classified: ActiveClassifiedAssistantLink,
  bareFeedLabel: string
): string {
  if (classified.type === "preview") {
    if (classified.target.kind === "media") return classified.target.title || "节目预览";
    if (classified.target.kind === "social") return classified.target.title || "账号预览";
    return bareFeedLabel;
  }
  if (classified.type === "discover_book") return classified.query || "查找电子书";
  if (classified.type === "open") return "在 Sip 打开";
  if (classified.type === "play_media") return formatClock(classified.seconds);
  return classified.title || "网页预览";
}

/**
 * Rewrites links inside assistant Markdown into short, clean internal `sip://` preview/open hrefs
 * with human-readable Markdown titles so `TextView` hover hints never expose raw `.xml` / encoded
 * feed URLs. Original URLs and labels are preserved in the returned `links` lookup map for clicks
 * and right-click copying.
 */
export function prepareAssistantMarkdown(
  markdown: string,
  options?: PrepareAssistantMarkdownOptions
): PreparedAssistantMarkdown {
  const links = new Map<string, PreparedAssistantLink>();
  const mediaCtx = options?.mediaContext;
  const hasMediaDefault = Boolean(mediaCtx?.defaultEpisode?.id);
  if (
    !markdown ||
    (!hasMediaDefault &&
      !markdown.includes("http://") &&
      !markdown.includes("https://") &&
      !markdown.includes("sip://"))
  ) {
    return { markdown: markdown || "", links };
  }

  const streaming = Boolean(options?.streaming);
  const bareFeedLabel = options?.bareFeedLabel ?? "订阅源预览";
  const formatHint = options?.formatHint ?? defaultFormatHint;
  let seq = 0;
  let currentEpisode: AssistantMediaEpisodeRef | null = mediaCtx?.defaultEpisode ?? null;

  const updateCurrentEpisode = (id: string, fallbackTitle?: string) => {
    const known = mediaCtx?.knownEpisodes?.[id];
    currentEpisode = known
      ? { ...known, title: known.title || fallbackTitle }
      : { id, title: fallbackTitle };
  };

  const registerLink = (rawUrl: string, cleanLabel: string): { href: string; hint: string } | null => {
    const classified = classifyAssistantLink(rawUrl, cleanLabel);
    if (classified.type === "ignore") return null;

    seq += 1;
    let href: string;
    let derivedTitle: string;
    let copyUrl: string;

    if (classified.type === "preview") {
      href = `sip://preview/${classified.target.kind}/${seq}`;
      derivedTitle = classified.target.title;
      copyUrl =
        classified.target.kind === "rss"
          ? classified.target.url
          : classified.target.kind === "qiaomu"
            ? classified.target.siteUrl || rawUrl
            : classified.target.input;
    } else if (classified.type === "discover_book") {
      href = `sip://preview/book/${seq}`;
      derivedTitle = classified.query;
      copyUrl = rawUrl;
    } else if (classified.type === "open") {
      href = `sip://open/${classified.kind}/${seq}`;
      derivedTitle = cleanLabel;
      copyUrl = rawUrl;
      if (classified.kind === "media") {
        updateCurrentEpisode(classified.id, cleanLabel || undefined);
      }
    } else if (classified.type === "play_media") {
      href = `sip://play/media/${seq}`;
      const epRef = mediaCtx?.knownEpisodes?.[classified.id];
      derivedTitle = epRef?.title || "";
      copyUrl = `sip://play/media/${encodeURIComponent(classified.id)}?t=${classified.seconds}`;
      rawUrl = copyUrl;
      updateCurrentEpisode(classified.id, epRef?.title);
    } else {
      href = `sip://preview/article/${seq}`;
      derivedTitle = classified.title;
      copyUrl = classified.url;
    }

    const resolvedTitle =
      classified.type === "play_media"
        ? derivedTitle || ""
        : cleanLabel || derivedTitle || copyUrl;
    const hint = formatHint(classified, resolvedTitle);
    links.set(href, {
      href,
      rawUrl,
      title: resolvedTitle || classified.type,
      copyUrl,
      classified,
    });
    return { href, hint };
  };

  const registerEpisodeTimestamp = (startSec: number, displayLabel: string): { href: string; hint: string } | null => {
    if (!currentEpisode?.id) return null;
    const rawUrl = `sip://play/media/${encodeURIComponent(currentEpisode.id)}?t=${startSec}`;
    return registerLink(rawUrl, displayLabel);
  };

  const rewritePlainTimestamps = (text: string, isLastSegmentOfMessage: boolean): string => {
    if (!currentEpisode?.id || !text.includes(":")) return text;
    PLAIN_TS_RE.lastIndex = 0;
    return text.replace(PLAIN_TS_RE, (match, startLabel: string, endLabel: string | undefined, offset: number, full: string) => {
      if (streaming && isLastSegmentOfMessage && offset + match.length === full.length) {
        return match;
      }
      const prefix = full.slice(Math.max(0, offset - 16), offset);
      if (DATE_PREFIX_RE.test(prefix)) return match;
      const startSec = validateTimestampRange(startLabel, endLabel, currentEpisode!);
      if (startSec === null) return match;
      const reg = registerEpisodeTimestamp(startSec, match);
      if (!reg) return match;
      return `[${match}](${reg.href} "${escapeMarkdownTitle(reg.hint)}")`;
    });
  };

  const rewriteBareUrls = (text: string, isLastSegmentOfMessage: boolean): string => {
    if (!text.includes("http://") && !text.includes("https://") && !text.includes("sip://")) {
      return rewritePlainTimestamps(text, isLastSegmentOfMessage);
    }
    BARE_URL_RE.lastIndex = 0;
    let lastEnd = 0;
    let result = "";
    let m: RegExpExecArray | null;
    while ((m = BARE_URL_RE.exec(text)) !== null) {
      const match = m[0];
      const offset = m.index;
      if (offset > lastEnd) {
        result += rewritePlainTimestamps(text.slice(lastEnd, offset), false);
      }
      lastEnd = offset + match.length;
      const { url, trailing } = trimTrailingAsciiPunct(match);
      if (!url) {
        result += match;
        continue;
      }
      if (streaming && isLastSegmentOfMessage && offset + match.length === text.length) {
        result += match;
        continue;
      }
      const isBareSip = url.startsWith("sip://");
      if (!isBareSip && !isRawFeedUrl(url)) {
        result += match;
        continue;
      }
      const classified = classifyAssistantLink(url);
      if (classified.type === "ignore") {
        result += match;
        continue;
      }
      const label = defaultBareLabel(classified, bareFeedLabel);
      const reg = registerLink(url, isBareSip ? "" : label);
      if (!reg) {
        result += match;
        continue;
      }
      result += `[${label}](${reg.href} "${escapeMarkdownTitle(reg.hint)}")${trailing}`;
    }
    if (lastEnd < text.length) {
      result += rewritePlainTimestamps(text.slice(lastEnd), isLastSegmentOfMessage);
    }
    return result;
  };

  const rewriteLine = (line: string, isLastLine: boolean): string => {
    let out = "";
    let plainStart = 0;
    let i = 0;

    const flushPlain = (end: number, isEndOfMessage: boolean) => {
      if (end > plainStart) {
        out += rewriteBareUrls(line.slice(plainStart, end), isEndOfMessage);
      }
      plainStart = end;
    };

    while (i < line.length) {
      // Inline backtick code spans: turn standalone podcast timestamps like `11:48` clickable; keep all other code verbatim.
      if (line[i] === "`" && (i === 0 || line[i - 1] !== "\\")) {
        flushPlain(i, false);
        const tickStart = i;
        while (i < line.length && line[i] === "`") i += 1;
        const tickLen = i - tickStart;
        let end = i;
        let closed = false;
        while (end < line.length) {
          if (line[end] === "`") {
            const runStart = end;
            while (end < line.length && line[end] === "`") end += 1;
            if (end - runStart === tickLen) {
              const inner = line.slice(i, runStart);
              if (tickLen === 1 && currentEpisode?.id) {
                const tm = INLINE_TS_CODE_RE.exec(inner);
                if (tm) {
                  const startSec = validateTimestampRange(tm[1]!, tm[2], currentEpisode);
                  if (startSec !== null) {
                    const label = inner.trim();
                    const reg = registerEpisodeTimestamp(startSec, label);
                    if (reg) {
                      out += `[${label}](${reg.href} "${escapeMarkdownTitle(reg.hint)}")`;
                      i = end;
                      plainStart = i;
                      closed = true;
                      break;
                    }
                  }
                }
              }
              out += line.slice(tickStart, end);
              i = end;
              plainStart = i;
              closed = true;
              break;
            }
          } else {
            end += 1;
          }
        }
        if (!closed) {
          out += line.slice(tickStart);
          return out;
        }
        continue;
      }

      // Skip Markdown images ![alt](src) verbatim.
      if (line[i] === "!" && line[i + 1] === "[" && (i === 0 || line[i - 1] !== "\\")) {
        let j = i + 2;
        let depth = 1;
        while (j < line.length && depth > 0) {
          if (line[j] === "\\" && j + 1 < line.length) {
            j += 2;
            continue;
          }
          if (line[j] === "[") depth += 1;
          else if (line[j] === "]") depth -= 1;
          if (depth === 0) break;
          j += 1;
        }
        if (depth === 0 && line[j + 1] === "(") {
          let k = j + 2;
          let parenDepth = 1;
          while (k < line.length && parenDepth > 0) {
            if (line[k] === "\\" && k + 1 < line.length) {
              k += 2;
              continue;
            }
            if (line[k] === "(") parenDepth += 1;
            else if (line[k] === ")") parenDepth -= 1;
            if (parenDepth === 0) break;
            k += 1;
          }
          if (parenDepth === 0) {
            flushPlain(i, false);
            out += line.slice(i, k + 1);
            i = k + 1;
            plainStart = i;
            continue;
          }
        }
      }

      // Scan Markdown links [label](destination "optional title").
      if (line[i] === "[" && (i === 0 || (line[i - 1] !== "\\" && line[i - 1] !== "!"))) {
        const labelStart = i + 1;
        let j = labelStart;
        let depth = 1;
        while (j < line.length && depth > 0) {
          if (line[j] === "\\" && j + 1 < line.length) {
            j += 2;
            continue;
          }
          if (line[j] === "[") depth += 1;
          else if (line[j] === "]") depth -= 1;
          if (depth === 0) break;
          j += 1;
        }
        if (depth === 0 && line[j + 1] === "(") {
          const labelEnd = j;
          const destStart = j + 2;
          let k = destStart;
          let parenDepth = 1;
          while (k < line.length && parenDepth > 0) {
            if (line[k] === "\\" && k + 1 < line.length) {
              k += 2;
              continue;
            }
            if (line[k] === "(") parenDepth += 1;
            else if (line[k] === ")") parenDepth -= 1;
            if (parenDepth === 0) break;
            k += 1;
          }
          if (parenDepth === 0) {
            const label = line.slice(labelStart, labelEnd);
            const trimmedDest = line.slice(destStart, k).trim();
            let rawUrl = trimmedDest;
            if (trimmedDest.startsWith("<")) {
              const gt = trimmedDest.indexOf(">");
              if (gt > 0) rawUrl = trimmedDest.slice(1, gt);
            } else {
              const wsMatch = trimmedDest.search(/\s/);
              if (wsMatch >= 0) rawUrl = trimmedDest.slice(0, wsMatch);
            }
            rawUrl = rawUrl.trim();
            const cleanLabel = cleanMarkdownLinkLabel(label);
            const reg = registerLink(rawUrl, cleanLabel);
            flushPlain(i, false);
            if (reg) {
              out += `[${label}](${reg.href} "${escapeMarkdownTitle(reg.hint)}")`;
            } else {
              out += line.slice(i, k + 1);
            }
            i = k + 1;
            plainStart = i;
            continue;
          }
        }
      }

      i += 1;
    }

    flushPlain(line.length, isLastLine);
    return out;
  };

  const lines = markdown.split("\n");
  let inFence = false;
  let fenceMarker = "";
  const outLines = lines.map((line, idx) => {
    const fm = FENCE_LINE_RE.exec(line);
    if (fm) {
      const marker = fm[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceMarker = fm[1]!;
      } else if (
        marker === fenceMarker[0] &&
        fm[1]!.length >= fenceMarker.length &&
        /^[ \t]*$/.test(fm[2] ?? "")
      ) {
        inFence = false;
        fenceMarker = "";
      }
      return line;
    }
    if (inFence) return line;
    return rewriteLine(line, idx === lines.length - 1);
  });

  return { markdown: outLines.join("\n"), links };
}
