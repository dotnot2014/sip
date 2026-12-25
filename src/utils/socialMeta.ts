/**
 * [INPUT]: 由 desktopPlatform 提供系统判断。依赖 SocialPostMeta, SocialVideoMeta, SocialLinkCard, RssArticle from ../types and bookServer from ../store/bookStore
 * [OUTPUT]: Pinterest 使用图片平台标记。提供缩略图回退。exports SHOW_XHS_UI_ENTRY, MAC_SAFARI_UA, isMacPlatform, isWindowsPlatform, isBenignWebViewError, formatLoginLoadError, SOCIAL_PLATFORM_REGISTRY, resolveSocialMediaUrl, rewriteVaultAssetUrl, unwrapSocialProxyUrl, extractSocialThumbnail, extractArticleThumbnail, extractArticleMediaFlags, looksLikeBinaryGarbage, extractArticleSocialPlainText, parseSocialMeta, platformBadgeMeta, inferSocialAuthPlatform, stripLegacyQuotedTail, extractSocialPlainText, prepareSocialArticleView, formatDisplaySocialHandle, and dedupeSocialSummary
 * [POS]: Single source of truth for parsing structured social envelopes, normalizing/re-signing proxy media URLs, inferring auth prompts, cleaning legacy quote pollution, and deduplicating social headlines across StreamList, ArticleReader, SocialStreamView, Sidebar, PreviewDrawer, DiscoverView, and SocialLoginDialog
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export { isMacPlatform, isWindowsPlatform } from "./desktopPlatform";
import { bookServer } from "../store/bookStore";
import type { RssArticle, SocialLinkCard, SocialPostMeta, SocialVideoMeta } from "../types";

export const SHOW_XHS_UI_ENTRY = false;

export type SocialDisplayHint = "microblog" | "forum" | "visual" | "longform";

export interface PlatformBadgeSpec {
  id: string;
  label: string;
  glyph: string;
  badgeBg: string;
  badgeFg: string;
  badgeContainerClass: string;
  badgeGlyphClass: string;
  displayHint: SocialDisplayHint;
  pillClass: string;
  textClass: string;
}

export const SOCIAL_PLATFORM_REGISTRY: Record<string, PlatformBadgeSpec> = {
  x: {
    id: "x",
    label: "X",
    glyph: "𝕏",
    badgeBg: "#181715",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#181715] dark:bg-[#F5F4F0]",
    badgeGlyphClass: "text-white dark:text-[#181715]",
    displayHint: "microblog",
    pillClass: "bg-[#EFECE6] dark:bg-[#252420]",
    textClass: "text-[#3D3A34] dark:text-[#D5D0C7]",
  },
  weibo: {
    id: "weibo",
    label: "微博",
    glyph: "微",
    badgeBg: "#E6162D",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#E6162D]",
    badgeGlyphClass: "text-white",
    displayHint: "microblog",
    pillClass: "bg-[#FFF3E6] dark:bg-[#322315]",
    textClass: "text-[#AF490C] dark:text-[#FFA45C]",
  },
  pinterest: {
    id: "pinterest",
    label: "Pinterest",
    glyph: "P",
    badgeBg: "#E60023",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#E60023]",
    badgeGlyphClass: "text-white",
    displayHint: "visual",
    pillClass: "bg-[#FFF0F2] dark:bg-[#3B1D22]",
    textClass: "text-[#BD0020] dark:text-[#FF929F]",
  },
  bluesky: {
    id: "bluesky",
    label: "Bluesky",
    glyph: "B",
    badgeBg: "#1185FE",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#1185FE]",
    badgeGlyphClass: "text-white",
    displayHint: "microblog",
    pillClass: "bg-[#EAF3FF] dark:bg-[#19283A]",
    textClass: "text-[#1D5FA7] dark:text-[#7BB8FF]",
  },
  jike: {
    id: "jike",
    label: "即刻",
    glyph: "J",
    badgeBg: "#FFE411",
    badgeFg: "#181715",
    badgeContainerClass: "bg-[#FFE411]",
    badgeGlyphClass: "text-[#181715]",
    displayHint: "microblog",
    pillClass: "bg-[#FEF7DB] dark:bg-[#332B12]",
    textClass: "text-[#8A6500] dark:text-[#FCD34D]",
  },
  threads: {
    id: "threads",
    label: "Threads",
    glyph: "@",
    badgeBg: "#272522",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#181715] dark:bg-[#F5F4F0]",
    badgeGlyphClass: "text-white dark:text-[#181715]",
    displayHint: "microblog",
    pillClass: "bg-[#EFECE6] dark:bg-[#252420]",
    textClass: "text-[#3D3A34] dark:text-[#D5D0C7]",
  },
  mastodon: {
    id: "mastodon",
    label: "Mastodon",
    glyph: "M",
    badgeBg: "#6364FF",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#6364FF]",
    badgeGlyphClass: "text-white",
    displayHint: "microblog",
    pillClass: "bg-[#EFEAFF] dark:bg-[#241E38]",
    textClass: "text-[#5842A8] dark:text-[#B9A8FF]",
  },
  xiaohongshu: {
    id: "xiaohongshu",
    label: "小红书",
    glyph: "红",
    badgeBg: "#FF2442",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#FF2442]",
    badgeGlyphClass: "text-white",
    displayHint: "visual",
    pillClass: "bg-[#FFEBEF] dark:bg-[#35181F]",
    textClass: "text-[#C81B34] dark:text-[#FF7D91]",
  },
  zhihu: {
    id: "zhihu",
    label: "知乎",
    glyph: "知",
    badgeBg: "#056DE8",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#056DE8]",
    badgeGlyphClass: "text-white",
    displayHint: "forum",
    pillClass: "bg-[#EBF4FF] dark:bg-[#17283D]",
    textClass: "text-[#056DE8] dark:text-[#66A8FF]",
  },
  reddit: {
    id: "reddit",
    label: "Reddit",
    glyph: "r",
    badgeBg: "#FF4500",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#FF4500]",
    badgeGlyphClass: "text-white",
    displayHint: "forum",
    pillClass: "bg-[#FFF1EB] dark:bg-[#351D13]",
    textClass: "text-[#CC3700] dark:text-[#FF8252]",
  },
  github: {
    id: "github",
    label: "GitHub",
    glyph: "G",
    badgeBg: "#24292F",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#24292F] dark:bg-[#EAE8E1]",
    badgeGlyphClass: "text-white dark:text-[#181715]",
    displayHint: "forum",
    pillClass: "bg-[#EFECE6] dark:bg-[#252420]",
    textClass: "text-[#3D3A34] dark:text-[#D5D0C7]",
  },
  hn: {
    id: "hn",
    label: "Hacker News",
    glyph: "Y",
    badgeBg: "#FF6600",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#FF6600]",
    badgeGlyphClass: "text-white",
    displayHint: "forum",
    pillClass: "bg-[#FFF3E6] dark:bg-[#332110]",
    textClass: "text-[#C94A00] dark:text-[#FF954D]",
  },
  substack: {
    id: "substack",
    label: "Substack",
    glyph: "S",
    badgeBg: "#FF6719",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#FF6719]",
    badgeGlyphClass: "text-white",
    displayHint: "longform",
    pillClass: "bg-[#FFF1EA] dark:bg-[#331F14]",
    textClass: "text-[#C94D0F] dark:text-[#FF8C52]",
  },
  v2ex: {
    id: "v2ex",
    label: "V2EX",
    glyph: "V",
    badgeBg: "#333344",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#333344] dark:bg-[#4B4B60]",
    badgeGlyphClass: "text-white",
    displayHint: "forum",
    pillClass: "bg-[#EDEDF2] dark:bg-[#24242C]",
    textClass: "text-[#3A3A4E] dark:text-[#C5C5D6]",
  },
  bilibili: {
    id: "bilibili",
    label: "B 站",
    glyph: "B",
    badgeBg: "#FB7299",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#FB7299]",
    badgeGlyphClass: "text-white",
    displayHint: "microblog",
    pillClass: "bg-[#FFEDF3] dark:bg-[#351824]",
    textClass: "text-[#D44470] dark:text-[#FF8EB0]",
  },
  wechat: {
    id: "wechat",
    label: "公众号",
    glyph: "公",
    badgeBg: "#07C160",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#07C160]",
    badgeGlyphClass: "text-white",
    displayHint: "longform",
    pillClass: "bg-[#E9F9F0] dark:bg-[#132E1F]",
    textClass: "text-[#06994D] dark:text-[#4CE093]",
  },
  youtube: {
    id: "youtube",
    label: "YouTube",
    glyph: "▶",
    badgeBg: "#FF0000",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#FF0000]",
    badgeGlyphClass: "text-white",
    displayHint: "visual",
    pillClass: "bg-[#FFEAEA] dark:bg-[#361616]",
    textClass: "text-[#CC0000] dark:text-[#FF7A7A]",
  },
  ted: {
    id: "ted",
    label: "TED",
    glyph: "T",
    badgeBg: "#E62B1E",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#E62B1E]",
    badgeGlyphClass: "text-white",
    displayHint: "visual",
    pillClass: "bg-[#FFEBEB] dark:bg-[#361616]",
    textClass: "text-[#C82317] dark:text-[#FF7B72]",
  },
  blogs: {
    id: "blogs",
    label: "独立博客",
    glyph: "博",
    badgeBg: "#E96F1A",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#E96F1A]",
    badgeGlyphClass: "text-white",
    displayHint: "longform",
    pillClass: "bg-[#FFF3E6] dark:bg-[#332110]",
    textClass: "text-[#C94A00] dark:text-[#FF954D]",
  },
  podcast: {
    id: "podcast",
    label: "播客",
    glyph: "播",
    badgeBg: "#7C3AED",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#7C3AED]",
    badgeGlyphClass: "text-white",
    displayHint: "visual",
    pillClass: "bg-[#F3EEFF] dark:bg-[#261A3B]",
    textClass: "text-[#6D28D9] dark:text-[#C4B5FD]",
  },
  web: {
    id: "web",
    label: "网页",
    glyph: "网",
    badgeBg: "#6B675E",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#6B675E]",
    badgeGlyphClass: "text-white",
    displayHint: "longform",
    pillClass: "bg-[#EFECE6] dark:bg-[#252420]",
    textClass: "text-[#5C5952] dark:text-[#B5B0A6]",
  },
  telegram: {
    id: "telegram",
    label: "Telegram",
    glyph: "T",
    badgeBg: "#229ED9",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#229ED9]",
    badgeGlyphClass: "text-white",
    displayHint: "microblog",
    pillClass: "bg-[#E9F6FC] dark:bg-[#142A36]",
    textClass: "text-[#1778A8] dark:text-[#74C8F2]",
  },
  medium: {
    id: "medium",
    label: "Medium",
    glyph: "M",
    badgeBg: "#181715",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#181715] dark:bg-[#F5F4F0]",
    badgeGlyphClass: "text-white dark:text-[#181715]",
    displayHint: "longform",
    pillClass: "bg-[#EFECE6] dark:bg-[#252420]",
    textClass: "text-[#3D3A34] dark:text-[#D5D0C7]",
  },
  google_news: {
    id: "google_news",
    label: "Google News",
    glyph: "G",
    badgeBg: "#1A73E8",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#1A73E8]",
    badgeGlyphClass: "text-white",
    displayHint: "longform",
    pillClass: "bg-[#EAF2FE] dark:bg-[#17263D]",
    textClass: "text-[#1A5CC2] dark:text-[#7BB0FF]",
  },
  news: {
    id: "news",
    label: "全球新闻",
    glyph: "新",
    badgeBg: "#1A73E8",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#1A73E8]",
    badgeGlyphClass: "text-white",
    displayHint: "longform",
    pillClass: "bg-[#EAF2FE] dark:bg-[#17263D]",
    textClass: "text-[#1A5CC2] dark:text-[#7BB0FF]",
  },
  scholar: {
    id: "scholar",
    label: "学术论文",
    glyph: "学",
    badgeBg: "#4F46E5",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#4F46E5]",
    badgeGlyphClass: "text-white",
    displayHint: "longform",
    pillClass: "bg-[#EEF0FF] dark:bg-[#202040]",
    textClass: "text-[#4338CA] dark:text-[#A5B4FC]",
  },
  arxiv: {
    id: "arxiv",
    label: "arXiv",
    glyph: "A",
    badgeBg: "#B31B1B",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#B31B1B]",
    badgeGlyphClass: "text-white",
    displayHint: "longform",
    pillClass: "bg-[#FCEEEE] dark:bg-[#361A1A]",
    textClass: "text-[#9A1B1B] dark:text-[#F29191]",
  },
  sspai: {
    id: "sspai",
    label: "少数派",
    glyph: "派",
    badgeBg: "#D71A1B",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#D71A1B]",
    badgeGlyphClass: "text-white",
    displayHint: "longform",
    pillClass: "bg-[#FDEEEE] dark:bg-[#381A1A]",
    textClass: "text-[#B8191A] dark:text-[#F78D8E]",
  },
  douyin: {
    id: "douyin",
    label: "抖音",
    glyph: "抖",
    badgeBg: "#181715",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#181715] dark:bg-[#F5F4F0]",
    badgeGlyphClass: "text-white dark:text-[#181715]",
    displayHint: "visual",
    pillClass: "bg-[#EFECE6] dark:bg-[#252420]",
    textClass: "text-[#3D3A34] dark:text-[#D5D0C7]",
  },
  everyinfra: {
    id: "everyinfra",
    label: "EveryInfra",
    glyph: "E",
    badgeBg: "#2563EB",
    badgeFg: "#FFFFFF",
    badgeContainerClass: "bg-[#2563EB]",
    badgeGlyphClass: "text-white",
    displayHint: "longform",
    pillClass: "bg-[#EAF1FE] dark:bg-[#162442]",
    textClass: "text-[#1D4ED8] dark:text-[#93C5FD]",
  },
};

export const PLATFORM_ORDER = [
  "x",
  "zhihu",
  "jike",
  "weibo",
  "reddit",
  "github",
  "hn",
  "bluesky",
  "mastodon",
  "substack",
  "v2ex",
  "xiaohongshu",
  "threads",
  "bilibili",
] as const;

export function platformBadgeMeta(platform?: string | null): PlatformBadgeSpec {
  const key = (platform ?? "").trim().toLowerCase();
  return SOCIAL_PLATFORM_REGISTRY[key] ?? SOCIAL_PLATFORM_REGISTRY.web;
}

export interface SocialThumbInfo {
  url: string;
  kind: "image" | "video" | "link" | "quoted";
  extraCount: number;
}

export interface ArticleMediaFlags {
  imageCount: number;
  hasVideo: boolean;
  videoDurationMs: number | null;
  hasAudio: boolean;
  hasLink: boolean;
  hasQuoted: boolean;
}

const SKIP_HTML_IMAGE_RE = /(?:spacer|pixel|tracking|1x1|favicon|emoji|twemoji|\.svg(?:$|\?))/i;

export function extractHtmlImageUrls(html?: string | null): string[] {
  if (!html) return [];
  const results: string[] = [];
  const seen = new Set<string>();
  const re = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const raw = (m[1] || m[2] || "").trim().replace(/&amp;/g, "&");
    if (!raw || raw.startsWith("data:") || SKIP_HTML_IMAGE_RE.test(raw)) continue;
    if (!seen.has(raw)) {
      seen.add(raw);
      results.push(raw);
    }
    if (results.length >= 12) break;
  }
  if (results.length === 0) {
    const mdRe = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)(?:\s+[^)]*)?\)/gi;
    while ((m = mdRe.exec(html)) !== null) {
      const raw = (m[1] || "").trim().replace(/&amp;/g, "&");
      if (!raw || SKIP_HTML_IMAGE_RE.test(raw)) continue;
      if (!seen.has(raw)) {
        seen.add(raw);
        results.push(raw);
      }
      if (results.length >= 12) break;
    }
  }
  return results;
}

export function extractFirstHtmlImage(html?: string | null): string | null {
  return extractHtmlImageUrls(html)[0] ?? null;
}

/** Strips `<img>` tags and solo image wrapper `<p>`/`<figure>` blocks so TextView never prints image alt text placeholders. */
export function stripHtmlImages(html: string): string {
  if (!html) return "";
  return html
    .replace(/<figure\b[^>]*>\s*<img\b[^>]*>\s*(?:<figcaption\b[^>]*>[\s\S]*?<\/figcaption>)?\s*<\/figure>/gi, "")
    .replace(/<p\b[^>]*>\s*<img\b[^>]*\/?>\s*<\/p>/gi, "")
    .replace(/<img\b[^>]*\/?>/gi, "")
    .trim();
}

/**
 * 6 级社交列表缩略图兜底提取：
 * 1. 主帖首图（多图带 extraCount）；2. 主帖视频封面；3. 外链卡片图；4. 引用原帖配图/视频封面；5. art.image；6. 正文 HTML 首图。
 */
export function extractSocialThumbnail(
  art: RssArticle,
  meta: SocialPostMeta | null,
): SocialThumbInfo | null {
  if (meta?.images && meta.images.length > 0) {
    const first = resolveSocialMediaUrl(meta.images[0], "image");
    if (first) {
      return {
        url: first,
        kind: "image",
        extraCount: Math.max(0, meta.images.length - 1),
      };
    }
  }
  if (meta?.video?.poster) {
    const poster = resolveSocialMediaUrl(meta.video.poster, "image");
    if (poster) return { url: poster, kind: "video", extraCount: 0 };
  }
  const linkThumb = meta?.linkCard?.thumb || meta?.links?.[0]?.thumb;
  if (linkThumb) {
    const url = resolveSocialMediaUrl(linkThumb, "image");
    if (url) return { url, kind: "link", extraCount: 0 };
  }
  if (meta?.quoted?.images && meta.quoted.images.length > 0) {
    const qImg = resolveSocialMediaUrl(meta.quoted.images[0], "image");
    if (qImg) {
      return {
        url: qImg,
        kind: "quoted",
        extraCount: Math.max(0, meta.quoted.images.length - 1),
      };
    }
  }
  if (meta?.quoted?.video?.poster) {
    const qPoster = resolveSocialMediaUrl(meta.quoted.video.poster, "image");
    if (qPoster) return { url: qPoster, kind: "quoted", extraCount: 0 };
  }
  if (art.image) {
    const fallback = resolveSocialMediaUrl(art.image, "image");
    if (fallback) {
      return { url: fallback, kind: art.videoUrl ? "video" : "image", extraCount: 0 };
    }
  }
  const htmlImg = extractFirstHtmlImage(art.contentHtml);
  if (htmlImg) {
    const resolved = resolveSocialMediaUrl(htmlImg, "image");
    if (resolved) {
      return { url: resolved, kind: art.videoUrl ? "video" : "image", extraCount: 0 };
    }
  }
  return null;
}

const INTERNAL_SOCIAL_ID_RE =
  /^(?:(?:uid|id)[:_-]?\d+|\d{6,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24,})$/i;

/**
 * Formats a social handle for reader/stream UI display, suppressing raw internal user IDs
 * (such as Weibo `uid:1288345514` or Jike UUIDs) and redundant handles identical to the author name.
 */
export function formatDisplaySocialHandle(
  handle?: string | null,
  author?: string | null,
): string {
  const raw = (handle ?? "").trim();
  if (!raw) return "";
  const bare = raw.replace(/^@+/, "").trim();
  if (!bare) return "";
  if (INTERNAL_SOCIAL_ID_RE.test(bare) || INTERNAL_SOCIAL_ID_RE.test(raw)) {
    return "";
  }
  const cleanAuthor = (author ?? "").trim().replace(/^@+/, "").toLowerCase();
  if (cleanAuthor && bare.toLowerCase() === cleanAuthor) {
    return "";
  }
  return raw;
}

/**
 * Removes verbatim or ellipsis-truncated headline duplication from social stream summaries
 * while preserving genuinely additional body lines beneath hashtag/topic headers.
 */
export function dedupeSocialSummary(title?: string | null, summary?: string | null): string {
  const rawSummary = (summary ?? "").trim();
  if (!rawSummary) return "";
  const cleanTitle = (title ?? "")
    .replace(/\s*(?:\u2026|\.{2,})\s*$/u, "")
    .replace(/[ \t]+/g, " ")
    .trim();
  if (!cleanTitle) return rawSummary;

  const lines = rawSummary
    .split(/\r?\n+/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);
  if (lines.length >= 2) {
    const first = lines[0];
    if (first === cleanTitle || (cleanTitle.length >= 4 && first.startsWith(cleanTitle))) {
      const rest = lines.slice(1).join(" ").trim();
      if (!rest) return "";
      const restClean = rest.replace(/\s+/g, "");
      const titleClean = cleanTitle.replace(/\s+/g, "");
      if (restClean === titleClean) return "";
      return rest;
    }
  }

  const flatTitle = cleanTitle.replace(/\s+/g, "");
  const flatSummary = rawSummary.replace(/\s+/g, "");
  if (flatSummary === flatTitle) return "";
  if (flatTitle.length >= 8 && flatSummary.startsWith(flatTitle)) {
    return "";
  }
  return rawSummary;
}

const articleThumbCache = new WeakMap<RssArticle, { key: string; meta: SocialPostMeta | null; value: SocialThumbInfo | null }>();
const articleMediaFlagsCache = new WeakMap<RssArticle, { meta: SocialPostMeta | null; value: ArticleMediaFlags }>();
const articlePlainTextCache = new WeakMap<RssArticle, { hasQuoted: boolean; text: string }>();
const articleBodyPlainTextCache = new WeakMap<RssArticle, { hasQuoted: boolean; text: string }>();

function currentServerProxyKey(): string {
  const srv = bookServer();
  return `${srv?.baseUrl ?? ""}:${srv?.token ?? ""}`;
}

/** 统一列表缩略图提取（兼容社交动态与普通 RSS/文章 HTML 首图兜底，按文章对象与 meta 引用缓存）。 */
export function extractArticleThumbnail(
  art: RssArticle,
  meta: SocialPostMeta | null,
): SocialThumbInfo | null {
  const key = currentServerProxyKey();
  const cached = articleThumbCache.get(art);
  if (cached && cached.key === key && cached.meta === meta) return cached.value;
  let value: SocialThumbInfo | null = null;
  if (meta) {
    value = extractSocialThumbnail(art, meta);
  } else if (art.image) {
    const resolved = resolveSocialMediaUrl(art.image, "image");
    if (resolved) {
      value = { url: resolved, kind: art.videoUrl ? "video" : "image", extraCount: 0 };
    }
  } else {
    const htmlImgs = extractHtmlImageUrls(art.contentHtml);
    if (htmlImgs.length > 0) {
      const resolved = resolveSocialMediaUrl(htmlImgs[0], "image");
      if (resolved) {
        value = { url: resolved, kind: art.videoUrl ? "video" : "image", extraCount: Math.max(0, htmlImgs.length - 1) };
      }
    }
  }
  articleThumbCache.set(art, { key, meta, value });
  return value;
}

/** 提取文章/动态包含的多媒体标记，用于在列表卡片呈现轻量微图标（按文章对象与 meta 引用缓存）。 */
export function extractArticleMediaFlags(
  art: RssArticle,
  meta: SocialPostMeta | null,
): ArticleMediaFlags {
  const cached = articleMediaFlagsCache.get(art);
  if (cached && cached.meta === meta) return cached.value;
  const htmlImages = meta ? [] : extractHtmlImageUrls(art.contentHtml);
  const directImages = meta?.images?.length ?? 0;
  const quotedImages = meta?.quoted?.images?.length ?? 0;
  const fallbackImgCount = directImages > 0 || quotedImages > 0 ? 0 : htmlImages.length > 0 ? htmlImages.length : art.image ? 1 : 0;
  const hasDirectVideo = Boolean(meta?.video || art.videoUrl);
  const hasQuotedVideo = Boolean(meta?.quoted?.video);
  const hasVideo = hasDirectVideo || hasQuotedVideo;
  const rawImageCount = Math.max(directImages, quotedImages, fallbackImgCount);
  // 若本身只是视频的封面图而非独立配图，避免同时标成图片+视频重复噪声；多图或显式图片仍保留。
  const imageCount = hasVideo && directImages === 0 && quotedImages === 0 ? 0 : rawImageCount;
  const flags: ArticleMediaFlags = {
    imageCount,
    hasVideo,
    videoDurationMs:
      meta?.video?.durationMs ??
      (meta?.video?.durationSec != null ? meta.video.durationSec * 1000 : null) ??
      meta?.quoted?.video?.durationMs ??
      (meta?.quoted?.video?.durationSec != null ? meta.quoted.video.durationSec * 1000 : null),
    hasAudio: Boolean(art.audioUrl),
    hasLink: Boolean(meta?.linkCard || (meta?.links?.length ?? 0) > 0),
    hasQuoted: Boolean(meta?.quoted),
  };
  articleMediaFlagsCache.set(art, { meta, value: flags });
  return flags;
}

export const MAC_SAFARI_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15";

/** Returns true for benign WebKit/WebView2 navigation cancellations emitted during OAuth redirects. */
export function isBenignWebViewError(message?: string | null, code?: string | null): boolean {
  const m = (message ?? "").toLowerCase();
  const c = (code ?? "").toLowerCase();
  return (
    c.includes("-999") ||
    c.includes("err_aborted") ||
    c.includes("cancelled") ||
    c.includes("canceled") ||
    m.includes("-999") ||
    m.includes("err_aborted") ||
    m.includes("nsurlerrorcancelled") ||
    m.includes("frame load interrupted") ||
    m.includes("cancelled") ||
    m.includes("canceled")
  );
}

/** Formats WebView network errors into concise Chinese guidance explaining system-proxy / TUN behavior. */
export function formatLoginLoadError(raw?: string | null, platformLabel?: string): string {
  const clean = (raw ?? "").trim() || "网络错误";
  const lower = clean.toLowerCase();
  const target = platformLabel ? `${platformLabel} ` : "";
  const isConnAbort =
    lower.includes("connection was aborted") ||
    lower.includes("connection reset") ||
    lower.includes("connection aborted") ||
    lower.includes("network connection was lost") ||
    lower.includes("err_connection_aborted") ||
    lower.includes("err_connection_reset") ||
    lower.includes("err_connection_closed");
  const isTimeout =
    lower.includes("timed out") ||
    lower.includes("timeout") ||
    lower.includes("err_timed_out");
  const isConnectOrDns =
    lower.includes("cannot connect") ||
    lower.includes("could not connect") ||
    lower.includes("failed to connect") ||
    lower.includes("not resolved") ||
    lower.includes("host not found") ||
    lower.includes("err_name_not_resolved") ||
    lower.includes("err_connection_refused") ||
    lower.includes("offline");

  if (isConnAbort) {
    return `${target}登录页连接被中断（${clean}）。内置登录窗仅跟随系统代理或 TUN 模式（不读取 Sip 独立代理或浏览器扩展），请检查代理后重试，或改用浏览器凭证登录。`;
  }
  if (isTimeout) {
    return `${target}登录页连接超时（${clean}）。请确认系统代理或 TUN 模式已正常接管该站点，也可直接改用浏览器凭证登录。`;
  }
  if (isConnectOrDns) {
    return `无法连接 ${target}登录页（${clean}）。内置登录窗仅跟随系统代理或 TUN 模式，请检查网络与代理设置后重试。`;
  }
  return `页面加载受阻（${clean}），请检查系统代理或 TUN 模式后重试。`;
}

const REFERER_PROXY_HOSTS = [
  "sinaimg.cn",
  "weibocdn.com",
  "miaopai.com",
  "weibo.com",
  "weibo.cn",
  "qpic.cn",
  "qlogo.cn",
  "pximg.net",
  "jike.city",
  "ruguoapp.com",
  "okjike.com",
  "jellow.site",
  "xhscdn.com",
  "xiaohongshu.com",
  "bilivideo.com",
  "bilivideo.cn",
  "hdslb.com",
  "cdninstagram.com",
  "fbcdn.net",
  "zhimg.com",
  "zhihu.com",
  "redd.it",
  "redditmedia.com",
  "redditstatic.com",
  "githubusercontent.com",
  "v2ex.co",
  "twimg.com",
];

export function rewriteVaultAssetUrl(raw: string): string | null {
  const m = raw.match(
    /^https?:\/\/(?:127\.0\.0\.1|localhost):\d+(\/vault-asset(?:\/[^?]+)?)\?([^#]+)/i,
  );
  if (!m) return null;
  const subPath = m[1];
  const query = m[2];
  let pathVal = "";
  for (const pair of query.split("&")) {
    const eq = pair.indexOf("=");
    if (eq < 0) continue;
    const key = pair.slice(0, eq);
    if (key === "path") {
      const encVal = pair.slice(eq + 1);
      try {
        pathVal = decodeURIComponent(encVal);
      } catch {
        pathVal = encVal;
      }
      break;
    }
  }
  if (!pathVal) return raw;
  const srv = bookServer();
  if (!srv?.baseUrl || !srv?.token) return raw;
  return `${srv.baseUrl}${subPath}?path=${encodeURIComponent(pathVal)}&token=${encodeURIComponent(srv.token)}`;
}

export function unwrapSocialProxyUrl(raw: string): string {
  const m = raw.match(
    /^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/(?:img-proxy|media-proxy)(?:\/[^?]+)?\?([^#]+)/i,
  );
  if (!m) return raw;
  try {
    const params = new URLSearchParams(m[1]);
    const orig = params.get("url");
    return orig && /^https?:\/\//i.test(orig) ? orig : raw;
  } catch {
    return raw;
  }
}

// -- 只回退 Pinterest 公开源中使用的尺寸。 --
export function pinterestThumbnail(src: string): string | null {
  const prefix = "https://i.pinimg.com/736x/";
  return src.startsWith(prefix) ? "https://i.pinimg.com/236x/" + src.slice(prefix.length) : null;
}

function normalizeCanonicalSocialUrl(raw: string): string {
  let u = unwrapSocialProxyUrl(raw.trim());
  if (u.startsWith("http://") && (u.includes("sinaimg.cn") || u.includes("twimg.com") || u.includes("bsky.app") || u.includes("jike.city") || u.includes("ruguoapp.com") || u.includes("jellow.site"))) {
    u = `https://${u.slice("http://".length)}`;
  }
  if (u.includes("cdn.bsky.app/img/") && !/@(jpeg|jpg|png|webp)(\?|$)/i.test(u)) {
    const qIdx = u.indexOf("?");
    u = qIdx >= 0 ? `${u.slice(0, qIdx)}@jpeg${u.slice(qIdx)}` : `${u}@jpeg`;
  }
  return u;
}

function needsProxyForHost(url: string, kind: "image" | "video"): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (kind === "video") {
      // X (video.twimg.com) 与 Bluesky (video.bsky.app HLS .m3u8) 允许匿名/跨域直连且含 Range/相对分片，
      // 对校验 Referer 防盗链的微博/即刻/小红书/B站视频走带浏览器请求头的流式代理。
      return (
        host === "weibocdn.com" ||
        host.endsWith(".weibocdn.com") ||
        host === "sinaimg.cn" ||
        host.endsWith(".sinaimg.cn") ||
        host === "miaopai.com" ||
        host.endsWith(".miaopai.com") ||
        host === "jike.city" ||
        host.endsWith(".jike.city") ||
        host === "ruguoapp.com" ||
        host.endsWith(".ruguoapp.com") ||
        host === "okjike.com" ||
        host.endsWith(".okjike.com") ||
        host === "jellow.site" ||
        host.endsWith(".jellow.site") ||
        host === "xhscdn.com" ||
        host.endsWith(".xhscdn.com") ||
        host === "xiaohongshu.com" ||
        host.endsWith(".xiaohongshu.com") ||
        host === "bilivideo.com" ||
        host.endsWith(".bilivideo.com") ||
        host === "bilivideo.cn" ||
        host.endsWith(".bilivideo.cn")
      );
    }
    return REFERER_PROXY_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

/**
 * 统一解析并修正社交媒体头像、图片、视频 URL：
 * 1. 自动解开旧版 SQLite 中残留的过期 `127.0.0.1:<oldPort>/img-proxy?...`；
 * 2. 补齐 Bluesky CDN 的 `@jpeg` 后缀与微博/twimg HTTPS；
 * 3. X/Bluesky 视频直连播放（保留 HLS 相对路径与 CDN Range），微博/即刻防盗链视频走带容器后缀的流式 `/media-proxy/stream.mp4`。
 */
export function resolveSocialMediaUrl(raw?: string | null, kind: "image" | "video" = "image"): string {
  if (!raw) return "";
  if (raw.startsWith("jike-video://")) return raw;
  const rewrittenVault = rewriteVaultAssetUrl(raw.trim());
  if (rewrittenVault !== null) return rewrittenVault;
  const canonical = normalizeCanonicalSocialUrl(raw);
  if (!canonical) return "";
  if (!/^https?:\/\//i.test(canonical)) return canonical;
  const srv = bookServer();
  if (!srv?.baseUrl || !srv?.token) return canonical;
  if (!needsProxyForHost(canonical, kind)) return canonical;
  const lower = canonical.toLowerCase();
  const pathPart = lower.split("?")[0] ?? lower;
  const endpoint =
    kind === "video"
      ? pathPart.endsWith(".m3u8") || lower.includes(".m3u8")
        ? "media-proxy/playlist.m3u8"
        : pathPart.endsWith(".ts")
          ? "media-proxy/seg.ts"
          : pathPart.endsWith(".m4s")
            ? "media-proxy/seg.m4s"
            : "media-proxy/stream.mp4"
      : "img-proxy";
  return `${srv.baseUrl}/${endpoint}?token=${encodeURIComponent(srv.token)}&url=${encodeURIComponent(canonical)}`;
}

function resolveVideoMeta(v?: SocialVideoMeta | null): SocialVideoMeta | null {
  if (!v || !v.url) return null;
  const resolvedUrl = resolveSocialMediaUrl(v.url, "video");
  if (!resolvedUrl) return null;
  return {
    ...v,
    url: resolvedUrl,
    poster: v.poster ? resolveSocialMediaUrl(v.poster, "image") : null,
  };
}

function resolveLinkCard(c?: SocialLinkCard | null): SocialLinkCard | null {
  if (!c || !c.url) return null;
  return {
    ...c,
    thumb: c.thumb ? resolveSocialMediaUrl(c.thumb, "image") : null,
  };
}

const parsedSocialMetaCache = new Map<string, SocialPostMeta | null>();
const MAX_SOCIAL_META_CACHE = 2000;

export function parseSocialMeta(raw?: string | null): SocialPostMeta | null {
  if (!raw) return null;
  if (parsedSocialMetaCache.has(raw)) {
    return parsedSocialMetaCache.get(raw) ?? null;
  }
  try {
    const parsed = JSON.parse(raw) as SocialPostMeta;
    if (!parsed || typeof parsed !== "object") {
      parsedSocialMetaCache.set(raw, null);
      return null;
    }
    const rawLinks = Array.isArray(parsed.links) ? parsed.links : [];
    const primaryCard = resolveLinkCard(parsed.linkCard ?? null);
    const mergedLinks: SocialLinkCard[] = [];
    const seen = new Set<string>();
    for (const item of [...(primaryCard ? [primaryCard] : []), ...rawLinks]) {
      const resolved = resolveLinkCard(item);
      if (resolved && !seen.has(resolved.url)) {
        seen.add(resolved.url);
        mergedLinks.push(resolved);
      }
    }
    const normalized: SocialPostMeta = {
      ...parsed,
      avatar: parsed.avatar ? resolveSocialMediaUrl(parsed.avatar, "image") : null,
      images: (Array.isArray(parsed.images) ? parsed.images : [])
        .map((img) => resolveSocialMediaUrl(img, "image"))
        .filter(Boolean),
      video: resolveVideoMeta(parsed.video ?? null),
      quoted: parsed.quoted
        ? {
            ...parsed.quoted,
            images: (Array.isArray(parsed.quoted.images) ? parsed.quoted.images : [])
              .map((img) => resolveSocialMediaUrl(img, "image"))
              .filter(Boolean),
            video: resolveVideoMeta(parsed.quoted.video ?? null),
            truncated: Boolean(parsed.quoted.truncated),
          }
        : null,
      linkCard: mergedLinks[0] ?? null,
      links: mergedLinks,
      truncated: Boolean(parsed.truncated),
      longtextChecked: Boolean(parsed.longtextChecked),
    };
    if (parsedSocialMetaCache.size >= MAX_SOCIAL_META_CACHE) {
      const oldest = parsedSocialMetaCache.keys().next().value;
      if (oldest !== undefined) parsedSocialMetaCache.delete(oldest);
    }
    parsedSocialMetaCache.set(raw, normalized);
    return normalized;
  } catch {
    parsedSocialMetaCache.set(raw, null);
    return null;
  }
}

/** Strips legacy `\n\n> 引用 ...` or `<blockquote>` tails emitted by older sync runs when structured `quoted` metadata exists. */
export function stripLegacyQuotedTail(raw: string, hasQuoted: boolean): string {
  if (!raw) return "";
  let s = raw.trim();
  if (hasQuoted) {
    s = s
      .replace(/(?:\r?\n){1,3}>\s*(?:引用|转发)[^\r\n]*(?:\r?\n>[^\r\n]*)*/g, "")
      .replace(/<blockquote>\s*<(?:p|strong)>(?:引用|转发)[\s\S]*?<\/blockquote>/gi, "")
      .trim();
  }
  return s;
}

/** Converts HTML or plain social body to readable plain text (preserving line breaks). */
export function extractSocialPlainText(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Detects corrupted binary/JPEG payloads decoded lossily as UTF-8 text. */
export function looksLikeBinaryGarbage(text?: string | null): boolean {
  if (!text) return false;
  const sample = text.slice(0, 600);
  if (!sample.length) return false;
  let fffd = 0;
  let ctrl = 0;
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (code === 0) return true;
    if (code === 0xfffd) {
      fffd++;
    } else if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
      ctrl++;
    }
  }
  return (fffd >= 4 && fffd * 100 / sample.length >= 8) || ctrl >= 6;
}

/** Cached wrapper stripping legacy quote tails and HTML tags for list/stream rows. */
export function extractArticleSocialPlainText(
  art: RssArticle,
  hasQuoted: boolean,
  preferContentHtml = false,
): string {
  const cache = preferContentHtml ? articleBodyPlainTextCache : articlePlainTextCache;
  const cached = cache.get(art);
  if (cached && cached.hasQuoted === hasQuoted) return cached.text;
  const rawHtml = looksLikeBinaryGarbage(art.contentHtml) ? "" : art.contentHtml || "";
  const rawSummary = looksLikeBinaryGarbage(art.summary) ? "" : art.summary || "";
  const source = preferContentHtml
    ? rawHtml || rawSummary || art.title
    : rawSummary || rawHtml || "";
  const rawText = extractSocialPlainText(stripLegacyQuotedTail(source, hasQuoted));
  const text = looksLikeBinaryGarbage(rawText) ? "" : rawText;
  cache.set(art, { hasQuoted, text });
  return text;
}

export interface PreparedSocialView {
  hasDistinctHeadline: boolean;
  headline: string;
  bodyForTextView: string;
  plainBody: string;
}

/**
 * Prepares a social post for Sip's 3-pane ArticleReader:
 * - Removes legacy quote walls when `meta.quoted` is rendered separately.
 * - Avoids duplicate giant H1 titles on short micro-posts (e.g. tweets/weibos <= 180 chars).
 * - Preserves a single clean H1 headline on long-form social essays when the first line is a concise headline.
 */
export function prepareSocialArticleView(
  art: RssArticle,
  meta: SocialPostMeta | null,
  resolvedHeadline: string
): PreparedSocialView {
  let rawSource = stripLegacyQuotedTail(
    art.contentHtml || art.summary || "",
    Boolean(meta?.quoted)
  );
  const isXArticleBody = rawSource.includes("x-article-body");
  if (
    !isXArticleBody &&
    ((meta && (meta.images.length > 0 || Boolean(meta.video))) || art.origin === "x_bookmark")
  ) {
    rawSource = stripHtmlImages(rawSource);
  }
  if (art.origin === "x_bookmark" && meta) {
    // Strip render_x_bookmark_html author prefix / video link / trailing link list already shown in structured UI cards
    rawSource = rawSource
      .replace(/^<div class="x-bookmark-body">\s*/i, "")
      .replace(/\s*<\/div>\s*$/i, "")
      .replace(/^\s*<p><strong>[^<]*<\/strong>(?:[^<]|<em>[^<]*<\/em>)*<\/p>\s*/i, "")
      .trim();
    if (meta.video) {
      rawSource = rawSource
        .replace(/<p>\s*<a\b[^>]*>(?:打开原视频流（MP4）|打开 GIF 动图)<\/a>\s*<\/p>/gi, "")
        .trim();
    }
    if (meta.links && meta.links.length > 0) {
      rawSource = rawSource
        .replace(/<hr\s*\/?>\s*<p><strong>关联链接<\/strong><\/p>\s*<ul>[\s\S]*?<\/ul>/i, "")
        .trim();
    }
  }
  const plain = extractSocialPlainText(rawSource);
  const lines = plain
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  const firstLine = lines[0] ?? "";
  if (isXArticleBody) {
    return {
      hasDistinctHeadline: Boolean(resolvedHeadline && resolvedHeadline.trim()),
      headline: resolvedHeadline || firstLine,
      bodyForTextView: rawSource,
      plainBody: plain || art.summary || "",
    };
  }
  const isForumPost = meta ? platformBadgeMeta(meta.platform).displayHint === "forum" : false;
  const isLongPost = isForumPost || (plain.length > 180 && lines.length >= 2 && firstLine.length <= 72);

  if (!isLongPost) {
    return {
      hasDistinctHeadline: false,
      headline: "",
      bodyForTextView: rawSource || `<p>${art.summary || "暂无正文内容"}</p>`,
      plainBody: plain || art.summary || "",
    };
  }

  // Strip the exact leading headline paragraph from bodyForTextView so headline is not shown twice
  let cleanedHtml = rawSource;
  const escapedFirst = firstLine
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const leadingParaRe = new RegExp(
    `^\\s*(?:<p>\\s*${escapedFirst}\\s*</p>|${escapedFirst}(?:<br\\s*/?>|\\n)+)`,
    "i"
  );
  const stripped = cleanedHtml.replace(leadingParaRe, "").trim();
  if (stripped.length > 0 && stripped !== cleanedHtml) {
    cleanedHtml = stripped;
  }

  return {
    hasDistinctHeadline: true,
    headline: resolvedHeadline || firstLine,
    bodyForTextView: cleanedHtml,
    plainBody: plain,
  };
}

/**
 * Infers which social platform login flow ("x" | "weibo" | "jike") should be offered
 * when a subscription or preview fetch fails due to missing/expired session credentials or 401/403/404 gates.
 */
export function inferSocialAuthPlatform(
  err: unknown,
  hintUrl?: string | null,
): "x" | "weibo" | "jike" | "zhihu" | "xiaohongshu" | "wechat" | "reddit" | null {
  const msg = String(err ?? "").toLowerCase();
  if (
    msg.includes("账号本身不可用") ||
    msg.includes("不存在或已改名") ||
    msg.includes("已被封禁") ||
    msg.includes("已设为私密") ||
    msg.includes("暂无公开推文") ||
    msg.includes("安全熔断中") ||
    msg.includes("已自动冷却") ||
    msg.includes("已进入冷却")
  ) {
    return null;
  }
  const hint = (hintUrl ?? "").toLowerCase();
  const hasFailSignal =
    msg.includes("登录") ||
    msg.includes("cookie") ||
    msg.includes("401") ||
    msg.includes("403") ||
    msg.includes("404") ||
    msg.includes("限流") ||
    msg.includes("无法读取") ||
    msg.includes("未返回") ||
    msg.includes("未能从") ||
    msg.includes("过期") ||
    msg.includes("失败");
  if (!hasFailSignal) return null;

  if (
    msg.includes("微信公众平台") ||
    msg.includes("mp.weixin.qq.com") ||
    hint.includes("mp.weixin.qq.com") ||
    hint.startsWith("wechat-mp://")
  ) {
    return "wechat";
  }

  if (
    msg.includes("小红书") ||
    msg.includes("xiaohongshu") ||
    msg.includes("xhs") ||
    hint.includes("xiaohongshu.com") ||
    hint.includes("xhslink.com")
  ) {
    return "xiaohongshu";
  }

  if (
    msg.includes("reddit") ||
    hint.includes("reddit.com") ||
    hint.startsWith("reddit:") ||
    hint.startsWith("r/")
  ) {
    return "reddit";
  }

  if (
    msg.includes("知乎") ||
    msg.includes("zhihu") ||
    hint.includes("zhihu.com") ||
    hint.startsWith("zhihu:")
  ) {
    return "zhihu";
  }
  if (
    msg.includes("即刻") ||
    msg.includes("okjike") ||
    msg.includes("jike") ||
    hint.includes("okjike.com") ||
    hint.startsWith("jike:")
  ) {
    return "jike";
  }
  if (
    msg.includes("微博") ||
    msg.includes("weibo") ||
    hint.includes("weibo.com") ||
    hint.includes("weibo.cn") ||
    hint.startsWith("weibo:")
  ) {
    return "weibo";
  }
  if (
    msg.includes("twitter") ||
    msg.includes("x.com") ||
    msg.includes("书签") ||
    msg.includes("一键登录 x") ||
    hint.includes("x.com") ||
    hint.includes("twitter.com") ||
    hint.startsWith("x:")
  ) {
    return "x";
  }
  return null;
}
