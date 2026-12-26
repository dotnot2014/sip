/**
 * [INPUT]: B 站视频 bvid、分 P 编号与 JSON 请求器。
 * [OUTPUT]: 可靠获取 B 站字幕轨道列表与正文，防止旧版 player/v2?bvid 接口返回串台字幕。
 * [POS]: 吸收自乔木剪藏 bilibili-captions.ts，零 DOM 依赖，兼容 Chrome/Safari 与 Node 单测。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { CaptionCue } from "./types.ts";

export type GetJsonFn = (url: string, withCredentials: boolean) => Promise<unknown>;

export interface BilibiliSubtitleTrack {
  id: string;
  label: string;
  language: string;
  languageCode: string;
  auto: boolean;
  url: string;
}

export interface BilibiliCaptionsResult {
  cues: CaptionCue[];
  needLogin: boolean;
  tracks: BilibiliSubtitleTrack[];
  selected?: string;
}

interface RawTrack {
  id?: number;
  lan?: string;
  lan_doc?: string;
  is_ai_subtitle?: boolean;
  subtitle_url?: string;
}

const BILIBILI_HOST_RE = /(^|\.)(bilibili\.com|hdslb\.com)$/i;
const MAX_LINES = 20_000;

export function safeBilibiliSubtitleUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw.startsWith("//") ? `https:${raw}` : raw);
    if (url.protocol !== "https:" || !BILIBILI_HOST_RE.test(url.hostname)) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

export function normalizeTracksFromPlayer(rawTracks: RawTrack[]): BilibiliSubtitleTrack[] {
  const seen = new Map<string, number>();
  return rawTracks
    .map((track, index) => ({ track, index }))
    .filter(({ track }) => Boolean(safeBilibiliSubtitleUrl(track.subtitle_url)))
    .sort((a, b) => (a.track.id ?? Infinity) - (b.track.id ?? Infinity) || a.index - b.index)
    .map(({ track }) => {
      const lan = String(track.lan || "und");
      const count = (seen.get(lan) ?? 0) + 1;
      seen.set(lan, count);
      const auto =
        Boolean(track.is_ai_subtitle) ||
        /^ai-/i.test(lan) ||
        /自动|ai/i.test(track.lan_doc || "");
      const languageCode = lan.replace(/^ai-/i, "");
      const baseLang = languageCode.split(/[-_]/)[0]?.toLowerCase() || languageCode;
      return {
        id: count > 1 ? `${lan}~${count}` : lan,
        label: (track.lan_doc || lan) + (auto && !/自动|ai/i.test(track.lan_doc || "") ? "（AI）" : ""),
        language: baseLang,
        languageCode,
        auto,
        url: safeBilibiliSubtitleUrl(track.subtitle_url)!,
      };
    });
}

export function pickPreferredBilibiliTrack(
  tracks: BilibiliSubtitleTrack[],
  preferred?: string,
): BilibiliSubtitleTrack | undefined {
  if (!tracks.length) return undefined;
  if (preferred) {
    const exact = tracks.find((t) => t.id === preferred || t.languageCode === preferred);
    if (exact) return exact;
  }
  return (
    tracks.find((t) => !t.auto && t.language === "en") ??
    tracks.find((t) => t.language === "en") ??
    tracks.find((t) => !t.auto && t.language === "zh") ??
    tracks.find((t) => !t.auto) ??
    tracks[0]
  );
}

/** 识别容易发生串台的旧版 /x/player/v2?bvid= 请求。 */
export function isUnreliableBilibiliPlayerUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (
      u.hostname === "api.bilibili.com" &&
      u.pathname === "/x/player/v2" &&
      u.searchParams.has("bvid")
    );
  } catch {
    return false;
  }
}

/** 包装 fetch：一旦可靠接口（wbi/v2 或 aid+cid）已成功响应，拦截同 cid 的不可靠旧接口响应。 */
export function withReliableBilibiliGuard(
  baseFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  const answeredCids = new Set<string>();
  return async (input, init) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let parsed: URL | null = null;
    try {
      parsed = new URL(urlStr);
    } catch {
      return await baseFetch(input, init);
    }
    const isPlayer =
      parsed.hostname === "api.bilibili.com" && /^\/x\/player\/(?:wbi\/)?v2$/.test(parsed.pathname);
    if (!isPlayer) return await baseFetch(input, init);
    const cid = parsed.searchParams.get("cid") || "";
    if (isUnreliableBilibiliPlayerUrl(urlStr) && cid && answeredCids.has(cid)) {
      return new Response(JSON.stringify({ code: 0, data: { subtitle: { subtitles: [] } } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    const res = await baseFetch(input, init);
    if (res.ok && !isUnreliableBilibiliPlayerUrl(urlStr) && cid) {
      answeredCids.add(cid);
    }
    return res;
  };
}

export async function listBilibiliTracks(
  bvid: string,
  page: number,
  getJson: GetJsonFn,
): Promise<{ tracks: BilibiliSubtitleTrack[]; needLogin: boolean }> {
  const view = (await getJson(
    `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
    true,
  )) as { code?: number; data?: { aid?: number; cid?: number; pages?: Array<{ cid?: number }> } };
  const data = view?.code === 0 ? view.data : undefined;
  const cid = data?.pages?.[Math.max(0, page - 1)]?.cid ?? data?.pages?.[0]?.cid ?? data?.cid;
  if (!data?.aid || !cid) throw new Error("无法读取 B 站视频信息");

  let player: { need_login_subtitle?: boolean; subtitle?: { subtitles?: RawTrack[] } } | null = null;
  for (const path of ["wbi/v2", "v2"]) {
    try {
      const answer = (await getJson(
        `https://api.bilibili.com/x/player/${path}?aid=${data.aid}&cid=${cid}`,
        true,
      )) as { code?: number; data?: { need_login_subtitle?: boolean; subtitle?: { subtitles?: RawTrack[] } } };
      if (answer?.code === 0 && answer.data) {
        player = answer.data;
        break;
      }
    } catch {
      // 尝试备用接口
    }
  }
  if (!player) throw new Error("无法读取 B 站字幕列表");
  const raw = Array.isArray(player.subtitle?.subtitles) ? player.subtitle!.subtitles! : [];
  const tracks = normalizeTracksFromPlayer(raw);
  return { tracks, needLogin: player.need_login_subtitle === true && raw.length === 0 };
}

export async function fetchBilibiliTrackCues(
  track: BilibiliSubtitleTrack,
  getJson: GetJsonFn,
): Promise<CaptionCue[]> {
  const file = (await getJson(track.url, false)) as {
    body?: Array<{ from?: number; to?: number; content?: string }>;
  };
  const lines = Array.isArray(file?.body) ? file.body : [];
  const cues: CaptionCue[] = [];
  for (const line of lines.slice(0, MAX_LINES)) {
    const text = typeof line.content === "string" ? line.content.replace(/\s+/g, " ").trim() : "";
    const from = Number(line.from);
    if (!text || !Number.isFinite(from) || from < 0) continue;
    const to = Number(line.to);
    cues.push({
      start: from,
      end: Number.isFinite(to) && to > from ? to : from + 2.5,
      text,
    });
  }
  return cues;
}

export async function fetchBilibiliCaptions(
  bvid: string,
  page: number,
  getJson: GetJsonFn,
  preferred?: string,
): Promise<BilibiliCaptionsResult> {
  const { tracks, needLogin } = await listBilibiliTracks(bvid, page, getJson);
  const track = pickPreferredBilibiliTrack(tracks, preferred);
  if (!track) return { cues: [], needLogin, tracks };
  const cues = await fetchBilibiliTrackCues(track, getJson);
  return { cues, needLogin: false, tracks, selected: track.id };
}
