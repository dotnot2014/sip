/**
 * [INPUT]: 页面 DOM 文档与 URL。
 * [OUTPUT]: 可插拔媒体探针：识别小宇宙、TED、YouTube、B 站与通用网页 <audio>/<video>/<track> 直链资源，标记受保护加密流。
 * [POS]: 吸收自乔木剪藏多平台媒体探测思路。Store 版不申请默认 cookies 权限，受保护流引导安装 Sip 桌面端。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export type MediaProbePlatform = "youtube" | "bilibili" | "xiaoyuzhou" | "ted" | "netflix" | "generic";

export interface MediaProbeResult {
  platform: MediaProbePlatform;
  key: string;
  pageUrl: string;
  title: string;
  author: string;
  description: string;
  mediaUrl?: string;
  durationSec?: number;
  hasNativeCaptions: boolean;
  protectedStream?: boolean;
}

function metaContent(doc: Document, selector: string): string {
  return doc.querySelector(selector)?.getAttribute("content")?.trim() ?? "";
}

function isDirectAudioOrVideoUrl(raw: string): boolean {
  if (!raw) return false;
  if (/^blob:|^data:/i.test(raw)) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return /\.(mp3|m4a|aac|wav|ogg|opus|flac|webm|mp4|m4v)(\?|$)/i.test(u.pathname + u.search) ||
      /audio|media|enclosure/i.test(u.hostname + u.pathname);
  } catch {
    return false;
  }
}

export function probeXiaoyuzhou(doc: Document, pageUrl: string): MediaProbeResult | null {
  let u: URL;
  try {
    u = new URL(pageUrl);
  } catch {
    return null;
  }
  if (!/(^|\.)xiaoyuzhoufm\.com$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/\/episode\/([0-9a-f]{24})/i);
  if (!m) return null;

  const audioEl = doc.querySelector<HTMLAudioElement>("audio[src], audio source[src]");
  const ogAudio = metaContent(doc, 'meta[property="og:audio"], meta[property="og:audio:url"]');
  const jsonLd = doc.querySelector('script[type="application/ld+json"]')?.textContent ?? "";
  let ldMedia = "";
  let ldAuthor = "";
  try {
    const parsed = JSON.parse(jsonLd) as {
      associatedMedia?: { contentUrl?: string };
      partOfSeries?: { name?: string };
    };
    ldMedia = parsed.associatedMedia?.contentUrl ?? "";
    ldAuthor = parsed.partOfSeries?.name ?? "";
  } catch {
    // 忽略非标准 JSON-LD
  }
  const mediaUrl =
    (audioEl && "currentSrc" in audioEl ? audioEl.currentSrc : "") ||
    audioEl?.getAttribute("src") ||
    ogAudio ||
    ldMedia ||
    undefined;

  return {
    platform: "xiaoyuzhou",
    key: `xiaoyuzhou:${m[1]}`,
    pageUrl,
    title: metaContent(doc, 'meta[property="og:title"]') || doc.title.trim(),
    author: ldAuthor || metaContent(doc, 'meta[name="author"]'),
    description: metaContent(doc, 'meta[property="og:description"], meta[name="description"]').slice(0, 400),
    mediaUrl: mediaUrl && /^https?:\/\//i.test(mediaUrl) ? mediaUrl : undefined,
    durationSec: audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : undefined,
    hasNativeCaptions: Boolean(doc.querySelector("track[kind='captions'], track[kind='subtitles']")),
  };
}

export function probeTed(doc: Document, pageUrl: string): MediaProbeResult | null {
  let u: URL;
  try {
    u = new URL(pageUrl);
  } catch {
    return null;
  }
  if (!/(^|\.)ted\.com$/i.test(u.hostname) || !u.pathname.startsWith("/talks/")) return null;
  const slug = u.pathname.replace(/^\/talks\//, "").split("/")[0] || "talk";
  const video = doc.querySelector<HTMLVideoElement>("video");
  const src = video?.currentSrc || video?.getAttribute("src") || "";
  return {
    platform: "ted",
    key: `ted:${slug}`,
    pageUrl,
    title: metaContent(doc, 'meta[property="og:title"]') || doc.title.trim(),
    author: metaContent(doc, 'meta[name="author"]'),
    description: metaContent(doc, 'meta[property="og:description"], meta[name="description"]').slice(0, 400),
    mediaUrl: isDirectAudioOrVideoUrl(src) ? src : undefined,
    durationSec: video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined,
    hasNativeCaptions: Boolean(doc.querySelector("track[kind='captions'], track[kind='subtitles']")),
    protectedStream: Boolean(src.startsWith("blob:")),
  };
}

export function probeYouTubeOrBilibili(doc: Document, pageUrl: string): MediaProbeResult | null {
  let u: URL;
  try {
    u = new URL(pageUrl);
  } catch {
    return null;
  }
  if (/(^|\.)youtube\.com$/i.test(u.hostname)) {
    const id = u.searchParams.get("v");
    if (!id) return null;
    return {
      platform: "youtube",
      key: `youtube:${id}`,
      pageUrl,
      title: metaContent(doc, 'meta[property="og:title"]') || doc.title.trim(),
      author: metaContent(doc, 'link[itemprop="name"], meta[name="author"]'),
      description: metaContent(doc, 'meta[name="description"]').slice(0, 400),
      hasNativeCaptions: true,
      protectedStream: true,
    };
  }
  if (/(^|\.)bilibili\.com$/i.test(u.hostname)) {
    const bv = u.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/i)?.[1];
    if (!bv) return null;
    const p = u.searchParams.get("p") || "1";
    return {
      platform: "bilibili",
      key: `bilibili:${bv}:${p}`,
      pageUrl,
      title: metaContent(doc, 'meta[property="og:title"]') || doc.title.trim(),
      author: metaContent(doc, 'meta[name="author"]'),
      description: metaContent(doc, 'meta[name="description"]').slice(0, 400),
      hasNativeCaptions: true,
      protectedStream: true,
    };
  }
  if (/(^|\.)netflix\.com$/i.test(u.hostname)) {
    return {
      platform: "netflix",
      key: `netflix:${u.pathname}`,
      pageUrl,
      title: doc.title.trim(),
      author: "",
      description: "",
      hasNativeCaptions: true,
      protectedStream: true,
    };
  }
  return null;
}

export function probeGenericPageMedia(doc: Document, pageUrl: string): MediaProbeResult | null {
  const mediaEls = Array.from(doc.querySelectorAll<HTMLMediaElement>("audio, video"));
  let directUrl: string | undefined;
  let durationSec: number | undefined;
  let hasBlob = false;
  let hasTrack = false;

  for (const el of mediaEls) {
    if (el.querySelector("track[kind='captions'], track[kind='subtitles']")) hasTrack = true;
    const candidates = [
      el.currentSrc || "",
      el.getAttribute("src") || "",
      ...Array.from(el.querySelectorAll("source")).map((s) => s.getAttribute("src") || ""),
    ];
    for (const c of candidates) {
      if (c.startsWith("blob:")) hasBlob = true;
      if (!directUrl && isDirectAudioOrVideoUrl(c)) {
        directUrl = c;
        if (Number.isFinite(el.duration) && el.duration > 0) durationSec = el.duration;
      }
    }
  }
  const ogAudio = metaContent(doc, 'meta[property="og:audio"]');
  if (!directUrl && isDirectAudioOrVideoUrl(ogAudio)) directUrl = ogAudio;

  if (!directUrl && !hasBlob && !hasTrack) return null;
  return {
    platform: "generic",
    key: `web:${pageUrl}`,
    pageUrl,
    title: metaContent(doc, 'meta[property="og:title"]') || doc.title.trim(),
    author: metaContent(doc, 'meta[name="author"]'),
    description: metaContent(doc, 'meta[name="description"], meta[property="og:description"]').slice(0, 400),
    mediaUrl: directUrl,
    durationSec,
    hasNativeCaptions: hasTrack,
    protectedStream: !directUrl && hasBlob,
  };
}

export function probePageMedia(doc: Document, pageUrl: string): MediaProbeResult | null {
  return (
    probeXiaoyuzhou(doc, pageUrl) ??
    probeTed(doc, pageUrl) ??
    probeYouTubeOrBilibili(doc, pageUrl) ??
    probeGenericPageMedia(doc, pageUrl)
  );
}
