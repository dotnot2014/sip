/**
 * [INPUT]: i18n 提供链接动作与账号标签。depends on types (DiscoverPreviewTarget, DiscoveryItem, HackerBookEntry, MediaSearchResult, MediaShow, PersonalFeed, QiaomuSource, SocialSearchPerson), classifyClipboardUrl/isLikelyMediaUrl/isLikelySocialUrl from ./format, platformBadgeMeta from ./socialMeta
 * [OUTPUT]: indexSubscriptions 保留同址首项。matchQiaomuSources 按入口字段和结果上限查找。commandSources 统一键盘、鼠标与订阅动作的目标。exports DiscoverCandidate, CommandSearchScope, normDiscoverUrl, isDiscoverSubscribed, buildLocalDiscoverCandidates, mergeRemoteDiscoverCandidates, buildLinkDirectSpec, isPersonSearchIntent, countSocialByPlatform, socialTrustTag
 * [POS]: Shared discovery normalization, deduplication, and link classification helper used by Cmd+K Spotlight and Discover flows
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type {
  DiscoverPreviewTarget,
  DiscoveryItem,
  HackerBookEntry,
  MediaSearchResult,
  MediaShow,
  PersonalFeed,
  QiaomuSource,
  SocialSearchPerson,
} from "../types";
import { classifyClipboardUrl, isLikelyMediaUrl, isLikelySocialUrl } from "./format";
import { t } from "./i18n";
import { platformBadgeMeta } from "./socialMeta";

export interface DiscoverCandidate {
  id: string;
  kind: "qiaomu" | "media" | "social" | "rss" | "book";
  title: string;
  subtitle: string;
  url: string;
  qiaomuSourceId?: string;
  subscribed: boolean;
  subscribeKind?: "media" | "rss" | "social" | "qiaomu";
  groupHint?: string;
  previewTarget?: DiscoverPreviewTarget;
  bookQuery?: string;
  isVideo?: boolean;
  platform?: string;
  isRemote?: boolean;
}

export interface LinkDirectSpec {
  normalizedUrl: string;
  kind: "media" | "rss" | "social";
  isSinglePost: boolean;
  previewTarget: DiscoverPreviewTarget;
  singleLabel: string;
  previewLabel: string;
  subscribeLabel: string;
}

export function normDiscoverUrl(url: string): string {
  return url.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "");
}

export function indexSubscriptions<T>(items: readonly T[], url: (item: T) => string) {
  const index = new Map<string, T>();
  for (const item of items) {
    const key = normDiscoverUrl(url(item));
    if (key && !index.has(key)) index.set(key, item);
  }
  return index;
}

// 保留三个入口各自的匹配字段。源对象随刷新替换，旧对象和检索文本一起回收。
const catalogText = {
  command: new WeakMap<QiaomuSource, string>(),
  discover: new WeakMap<QiaomuSource, string>(),
  browse: new WeakMap<QiaomuSource, string>(),
};

export function matchQiaomuSources(
  sources: readonly QiaomuSource[], query: string, mode: keyof typeof catalogText, limit = Infinity,
) {
  const matches: QiaomuSource[] = [];
  const cache = catalogText[mode];
  for (const s of sources) {
    let text = cache.get(s);
    if (text === undefined) {
      const name = mode === "discover" ? s.name : s.name + " " + (s.originalName ?? "");
      const detail = mode === "command" ? s.divider : s.divider + " " + (s.description ?? "");
      text = (name + " " + detail + " " + s.category).toLowerCase();
      cache.set(s, text);
    }
    if (!text.includes(query)) continue;
    matches.push(s);
    if (matches.length >= limit) break;
  }
  return matches;
}

const showsUrlSetCache = new WeakMap<MediaShow[], Set<string>>();
const feedsUrlSetCache = new WeakMap<PersonalFeed[], Set<string>>();

function getShowsUrlSet(shows: MediaShow[]): Set<string> {
  let set = showsUrlSetCache.get(shows);
  if (!set) {
    set = new Set<string>();
    for (const s of shows) {
      const f = normDiscoverUrl(s.feedUrl);
      if (f) set.add(f);
      if (s.link) {
        const l = normDiscoverUrl(s.link);
        if (l) set.add(l);
      }
    }
    showsUrlSetCache.set(shows, set);
  }
  return set;
}

function getFeedsUrlSet(feeds: PersonalFeed[]): Set<string> {
  let set = feedsUrlSetCache.get(feeds);
  if (!set) {
    set = new Set<string>();
    for (const f of feeds) {
      const u = normDiscoverUrl(f.url);
      if (u) set.add(u);
    }
    feedsUrlSetCache.set(feeds, set);
  }
  return set;
}

export function isDiscoverSubscribed(
  url: string,
  kind: "media" | "rss" | "social",
  shows: MediaShow[],
  feeds: PersonalFeed[]
): boolean {
  const k = normDiscoverUrl(url);
  if (!k) return false;
  if (kind === "media") {
    return getShowsUrlSet(shows).has(k);
  }
  return getFeedsUrlSet(feeds).has(k);
}

function matchRank(title: string, hay: string, q: string, unsubscribed: boolean): number {
  const t = title.toLowerCase();
  let score = unsubscribed ? 4 : 0;
  if (t === q) score += 100;
  else if (t.startsWith(q)) score += 60;
  else if (t.includes(q)) score += 30;
  else if (hay.includes(q)) score += 10;
  return score;
}

export function buildLocalDiscoverCandidates(params: {
  query: string;
  qiaomuSources: QiaomuSource[];
  discoveryItems: DiscoveryItem[];
  hackerBooks: HackerBookEntry[];
  shows: MediaShow[];
  feeds: PersonalFeed[];
  limit?: number;
}): DiscoverCandidate[] {
  const q = params.query.trim().toLowerCase();
  if (!q) return [];
  const cap = params.limit ?? 6;
  const scored: { rank: number; item: DiscoverCandidate }[] = [];
  const seenUrls = new Set<string>();
  const seenIds = new Set<string>();

  for (const s of params.qiaomuSources) {
    const hay = `${s.name} ${s.originalName ?? ""} ${s.divider} ${s.category}`.toLowerCase();
    if (!hay.includes(q)) continue;
    const id = `qm-${s.id}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const sub = s.subscribed !== false;
    const siteKey = s.siteUrl ? normDiscoverUrl(s.siteUrl) : "";
    if (siteKey) seenUrls.add(siteKey);
    scored.push({
      rank: matchRank(s.name, hay, q, !sub) + 8,
      item: {
        id,
        kind: "qiaomu",
        title: s.name,
        subtitle: `乔木精选 · ${s.divider}`,
        url: s.siteUrl || "",
        qiaomuSourceId: s.id,
        subscribed: sub,
        subscribeKind: "qiaomu",
        previewTarget: {
          kind: "qiaomu",
          sourceId: s.id,
          title: s.name,
          divider: s.divider,
          siteUrl: s.siteUrl,
        },
      },
    });
  }

  for (const d of params.discoveryItems) {
    const uKey = normDiscoverUrl(d.url);
    if (uKey && seenUrls.has(uKey)) continue;
    if (uKey) seenUrls.add(uKey);
    const hay = `${d.name} ${d.subtitle} ${d.description} ${d.tags.join(" ")}`.toLowerCase();
    const isMedia = d.kind === "media";
    const sub = isDiscoverSubscribed(d.url, isMedia ? "media" : "rss", params.shows, params.feeds);
    const subtitle =
      d.collection === "blogs"
        ? "独立博客"
        : d.collection === "wechat"
          ? "微信公众号"
          : isMedia
            ? d.isVideo
              ? "精选视频频道"
              : "精选播客"
            : d.subtitle || "精选 RSS";
    scored.push({
      rank: matchRank(d.name, hay, q, !sub) + (isMedia ? 6 : 4),
      item: {
        id: `${d.collection}-${d.id}`,
        kind: isMedia ? "media" : "rss",
        title: d.name,
        subtitle,
        url: d.url,
        subscribed: sub,
        subscribeKind: isMedia ? "media" : "rss",
        groupHint: d.collection === "featured" ? d.subtitle : undefined,
        isVideo: d.isVideo,
        previewTarget: isMedia
          ? {
              kind: "media",
              input: d.url,
              title: d.name,
              subtitle: d.subtitle,
              intro: d.description,
              cover: d.cover,
              isVideo: d.isVideo,
              hasDeep: d.hasDeep,
            }
          : {
              kind: "rss",
              url: d.url,
              title: d.name,
              subtitle: d.subtitle,
              description: d.description,
            },
      },
    });
  }

  let bookAdded = 0;
  for (const b of params.hackerBooks) {
    const title = b.tz ? `${b.tz} · ${b.t}` : b.t;
    const hay = `${b.t} ${b.tz ?? ""} ${(b.a || []).join(" ")}`.toLowerCase();
    if (!hay.includes(q)) continue;
    const author = (b.a || []).slice(0, 2).join(", ");
    scored.push({
      rank: matchRank(title, hay, q, true) - 2,
      item: {
        id: `hb-${b.id}`,
        kind: "book",
        title,
        subtitle: author ? `Hacker Books · ${author}` : "Hacker Books",
        url: "",
        subscribed: false,
        bookQuery: b.tz || b.t,
      },
    });
    if (++bookAdded >= 3) break;
  }

  scored.sort((a, b) => b.rank - a.rank);
  return scored.slice(0, cap).map((s) => s.item);
}

export function mergeRemoteDiscoverCandidates(params: {
  local: DiscoverCandidate[];
  mediaResults: MediaSearchResult[];
  socialResults: SocialSearchPerson[];
  shows: MediaShow[];
  feeds: PersonalFeed[];
  showSocial: boolean;
  maxTotal?: number;
}): DiscoverCandidate[] {
  const maxTotal = params.maxTotal ?? 8;
  const out = [...params.local];
  const seenUrls = new Set(out.map((c) => normDiscoverUrl(c.url)).filter(Boolean));
  const seenTitles = new Set(out.map((c) => c.title.trim().toLowerCase()));

  const pushUnique = (cand: DiscoverCandidate) => {
    if (out.length >= maxTotal) return;
    const uKey = normDiscoverUrl(cand.url);
    const tKey = cand.title.trim().toLowerCase();
    if (uKey && seenUrls.has(uKey)) return;
    if (!uKey && seenTitles.has(tKey)) return;
    if (uKey) seenUrls.add(uKey);
    seenTitles.add(tKey);
    out.push(cand);
  };

  if (params.showSocial) {
    for (const p of params.socialResults) {
      const meta = platformBadgeMeta(p.platform);
      const sub = isDiscoverSubscribed(p.inputUrl, "social", params.shows, params.feeds);
      const handleStr = p.handle ? ` · ${p.handle}` : "";
      pushUnique({
        id: `soc-${p.platform}-${p.id}`,
        kind: "social",
        title: p.name,
        subtitle: `${meta.label} 博主${handleStr}`,
        url: p.inputUrl,
        subscribed: sub,
        subscribeKind: "social",
        platform: p.platform,
        isRemote: true,
        previewTarget: {
          kind: "social",
          input: p.inputUrl,
          title: p.name,
          platform: p.platform,
          handle: p.handle,
          avatar: p.avatar,
          bio: p.bio,
        },
      });
    }
  }

  for (const r of params.mediaResults) {
    const sub = isDiscoverSubscribed(r.feedUrl, "media", params.shows, params.feeds);
    const sourceLabel =
      r.source === "bilibili"
        ? "B 站 UP 主"
        : r.source === "youtube"
          ? "YouTube 频道"
          : "播客 · Apple";
    const metaTail = r.author && r.author !== r.title ? ` · ${r.author}` : "";
    pushUnique({
      id: `media-${r.source}-${normDiscoverUrl(r.feedUrl)}`,
      kind: "media",
      title: r.title,
      subtitle: `${sourceLabel}${metaTail}`,
      url: r.feedUrl,
      subscribed: sub,
      subscribeKind: "media",
      isVideo: r.isVideo,
      isRemote: true,
      previewTarget: {
        kind: "media",
        input: r.feedUrl,
        title: r.title,
        subtitle: r.author,
        intro: r.intro,
        cover: r.cover,
        isVideo: r.isVideo,
        hasDeep: r.hasDeep,
      },
    });
  }

  return out;
}

export function buildLinkDirectSpec(rawInput: string, showSocial: boolean): LinkDirectSpec {
  const raw = rawInput.trim();
  const classified = classifyClipboardUrl(raw);
  const isSocial = showSocial && (isLikelySocialUrl(raw) || raw.startsWith("@"));
  const isMedia = !isSocial && isLikelyMediaUrl(raw);
  const normalizedUrl = isSocial
    ? raw.startsWith("@")
      ? `x:${raw}`
      : raw
    : raw.startsWith("http") || isMedia
      ? raw
      : `https://${raw}`;

  const kind: "media" | "rss" | "social" = isSocial ? "social" : isMedia ? "media" : "rss";
  const previewTarget: DiscoverPreviewTarget =
    kind === "social"
      ? { kind: "social", input: normalizedUrl, title: raw }
      : kind === "media"
        ? {
            kind: "media",
            input: normalizedUrl,
            title: raw,
            isVideo:
              raw.toLowerCase().includes("youtube") ||
              raw.toLowerCase().includes("bilibili") ||
              raw.toLowerCase().includes("b23.tv") ||
              /^bv[0-9a-z]{10}$/i.test(raw),
          }
        : { kind: "rss", url: normalizedUrl, title: raw };

  const isSinglePost = classified?.kind === "single_post" || classified?.kind === "article";
  const singleLabel = t(classified?.kind === "single_post" ? "command.openPost" : "command.openPage");
  const previewLabel = t(kind === "social" ? "command.previewSocial"
    : kind === "media" ? "command.previewMedia" : "command.previewFeed");
  const subscribeLabel = t(kind === "social" ? "command.subscribeSocial"
    : kind === "media" ? "command.subscribeMedia" : "command.subscribeRss", { url: raw });

  return {
    normalizedUrl,
    kind,
    isSinglePost,
    previewTarget,
    singleLabel,
    previewLabel,
    subscribeLabel,
  };
}

export type CommandSearchScope = "all" | "social" | "media" | "local" | "rss" | "books";

export function isPersonSearchIntent(query: string, socialResults: SocialSearchPerson[]): boolean {
  const q = query.trim().replace(/^@/, "").toLowerCase();
  if (!q || socialResults.length === 0) return false;
  return socialResults.slice(0, 3).some((p) => {
    const cleanHandle = p.handle.trim().replace(/^@/, "").toLowerCase();
    return (
      p.curated ||
      p.category.includes("认证") ||
      p.name.trim().toLowerCase() === q ||
      cleanHandle === q
    );
  });
}

export function countSocialByPlatform(
  socialResults: SocialSearchPerson[]
): Array<{ platform: string; count: number }> {
  const counts = new Map<string, number>();
  for (const p of socialResults) {
    const pf = p.platform.toLowerCase();
    counts.set(pf, (counts.get(pf) ?? 0) + 1);
  }
  const canonical = ["x", "weibo", "jike", "bluesky"];
  const ordered: Array<{ platform: string; count: number }> = [];
  for (const pf of canonical) {
    const n = counts.get(pf) ?? 0;
    if (n > 0) ordered.push({ platform: pf, count: n });
    counts.delete(pf);
  }
  for (const [pf, count] of counts.entries()) {
    if (count > 0) ordered.push({ platform: pf, count });
  }
  return ordered;
}

export function socialTrustTag(
  p: SocialSearchPerson
): { label: string; tone: "curated" | "verified" | "mirror" } | null {
  if (p.curated) return { label: t("command.picked"), tone: "curated" };
  if (p.category.includes("认证")) return { label: t("command.verified"), tone: "verified" };
  if (p.category === "搬运/粉丝") return { label: t("command.mirror"), tone: "mirror" };
  return null;
}

// 键盘打开、鼠标预览和订阅按钮必须指向同一来源。
export interface CommandSource {
  key: string;
  testSuffix: string;
  preview: DiscoverPreviewTarget;
}

export const commandSources = {
  media(row: MediaSearchResult): CommandSource {
    const id = normDiscoverUrl(row.feedUrl);
    return {
      key: `media:${id}`, testSuffix: `media-${id}`,
      preview: {
        kind: "media", input: row.feedUrl, title: row.title, subtitle: row.author,
        intro: row.intro, cover: row.cover, isVideo: row.isVideo, hasDeep: row.hasDeep,
      },
    };
  },
  social(row: SocialSearchPerson): CommandSource {
    return {
      key: `soc:${row.platform}:${row.id}`, testSuffix: `soc-${row.platform}-${row.id}`,
      preview: {
        kind: "social", input: row.inputUrl, title: row.name, platform: row.platform,
        handle: row.handle, avatar: row.avatar, bio: row.bio,
      },
    };
  },
  qiaomu(row: QiaomuSource): CommandSource {
    return {
      key: `qm:${row.id}`, testSuffix: `qm-${row.id}`,
      preview: {
        kind: "qiaomu", sourceId: row.id, title: row.name, divider: row.divider, siteUrl: row.siteUrl,
      },
    };
  },
  rss(row: DiscoveryItem): CommandSource {
    return {
      key: `rss:${normDiscoverUrl(row.url)}`, testSuffix: `rss-${row.id}`,
      preview: {
        kind: "rss", url: row.url, title: row.name, subtitle: row.subtitle, description: row.description,
      },
    };
  },
};
