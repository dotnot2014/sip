/**
 * [INPUT]: 视频平台的字幕文本或可选轨道信息。
 * [OUTPUT]: 把 JSON3、XML、VTT、TTML 和 B 站字幕转换为统一时轴，选择优先轨道。
 * [POS]: 字幕控制器共用的格式解析。播放器与网络请求由调用方负责。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { CaptionCue } from "./types.ts";

interface Json3Event {
  tStartMs?: number;
  dDurationMs?: number;
  segs?: Array<{ utf8?: string }>;
}

export interface PlayerTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
  name?: string;
}

export function parseJson3Captions(payload: { events?: Json3Event[] }): CaptionCue[] {
  const events = payload?.events;
  if (!Array.isArray(events)) return [];
  const cues: CaptionCue[] = [];
  for (const ev of events) {
    if (!Array.isArray(ev.segs)) continue;
    const text = ev.segs
      .map((s) => s.utf8 ?? "")
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    const start = (ev.tStartMs ?? 0) / 1000;
    const end = start + Math.max(1.2, (ev.dDurationMs ?? 2500) / 1000);
    cues.push({ start, end, text });
  }
  return cues;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

export function parseXmlCaptions(xml: string): CaptionCue[] {
  if (!xml || typeof xml !== "string") return [];
  const cues: CaptionCue[] = [];
  const textRe = /<text\s+[^>]*start="([0-9.]+)"(?:\s+dur="([0-9.]+)")?[^>]*>([\s\S]*?)<\/text>/gi;
  let m: RegExpExecArray | null;
  while ((m = textRe.exec(xml)) !== null) {
    const start = parseFloat(m[1]);
    const dur = m[2] ? parseFloat(m[2]) : 2.5;
    const raw = m[3].replace(/<[^>]+>/g, "");
    const text = decodeXmlEntities(raw).replace(/\s+/g, " ").trim();
    if (Number.isFinite(start) && text) {
      cues.push({ start, end: start + Math.max(1.2, dur), text });
    }
  }
  if (cues.length > 0) return cues;

  const pRe = /<p\s+[^>]*t="(\d+)"(?:\s+d="(\d+)")?[^>]*>([\s\S]*?)<\/p>/gi;
  while ((m = pRe.exec(xml)) !== null) {
    const start = parseInt(m[1], 10) / 1000;
    const dur = m[2] ? parseInt(m[2], 10) / 1000 : 2.5;
    const raw = m[3].replace(/<[^>]+>/g, "");
    const text = decodeXmlEntities(raw).replace(/\s+/g, " ").trim();
    if (Number.isFinite(start) && text) {
      cues.push({ start, end: start + Math.max(1.2, dur), text });
    }
  }
  return cues;
}

export function parseBilibiliCaptions(body: string): CaptionCue[] {
  const trimmed = (body ?? "").trim();
  if (!trimmed.startsWith("{")) return [];
  try {
    const parsed = JSON.parse(trimmed) as {
      body?: Array<{ from?: number; to?: number; content?: string }>;
    };
    if (!Array.isArray(parsed.body)) return [];
    const cues: CaptionCue[] = [];
    for (const row of parsed.body) {
      const text = (row.content ?? "").replace(/\s+/g, " ").trim();
      const start = Number(row.from ?? 0);
      const end = Number(row.to ?? start + 2.5);
      if (text && Number.isFinite(start)) {
        cues.push({ start, end: Math.max(start + 0.8, end), text });
      }
    }
    return cues;
  } catch {
    return [];
  }
}

function parseTimestampToken(raw: string): number {
  const clean = raw.trim().replace(",", ".");
  if (clean.endsWith("s")) {
    const val = parseFloat(clean.slice(0, -1));
    return Number.isFinite(val) ? val : 0;
  }
  const parts = clean.split(":").map((p) => parseFloat(p));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] ?? 0;
}

export function parseVttOrTtmlCaptions(body: string): CaptionCue[] {
  const trimmed = (body ?? "").trim();
  if (!trimmed) return [];
  const cues: CaptionCue[] = [];

  if (trimmed.includes("<p ") && trimmed.includes("begin=")) {
    const pRe = /<p\s+[^>]*begin="([^"]+)"(?:\s+end="([^"]+)")?[^>]*>([\s\S]*?)<\/p>/gi;
    let m: RegExpExecArray | null;
    while ((m = pRe.exec(trimmed)) !== null) {
      const start = parseTimestampToken(m[1]);
      const end = m[2] ? parseTimestampToken(m[2]) : start + 2.5;
      const text = decodeXmlEntities(
        m[3].replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, ""),
      )
        .replace(/\s+/g, " ")
        .trim();
      if (text) cues.push({ start, end: Math.max(start + 0.8, end), text });
    }
    if (cues.length > 0) return cues;
  }

  // WebVTT / SRT style
  const blocks = trimmed.replace(/\r\n/g, "\n").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    const arrowIdx = lines.findIndex((l) => l.includes("-->"));
    if (arrowIdx < 0) continue;
    const [a, b] = lines[arrowIdx].split("-->").map((s) => s.trim().split(/\s+/)[0]);
    const start = parseTimestampToken(a);
    const end = parseTimestampToken(b);
    const text = decodeXmlEntities(
      lines
        .slice(arrowIdx + 1)
        .join(" ")
        .replace(/<[^>]+>/g, ""),
    )
      .replace(/\s+/g, " ")
      .trim();
    if (text && Number.isFinite(start)) {
      cues.push({ start, end: Math.max(start + 0.8, end), text });
    }
  }
  return cues;
}

export function parseTimedTextPayload(body: string): CaptionCue[] {
  const trimmed = (body ?? "").trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed?.events)) return parseJson3Captions(parsed);
      if (Array.isArray(parsed?.body)) return parseBilibiliCaptions(trimmed);
      return [];
    } catch {
      return [];
    }
  }
  if (trimmed.startsWith("<")) {
    const xmlCues = parseXmlCaptions(trimmed);
    return xmlCues.length > 0 ? xmlCues : parseVttOrTtmlCaptions(trimmed);
  }
  if (trimmed.includes("-->")) {
    return parseVttOrTtmlCaptions(trimmed);
  }
  return [];
}

export function pickPreferredTrack(tracks: PlayerTrack[]): PlayerTrack | null {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  return (
    tracks.find((t) => t.languageCode?.startsWith("en") && t.kind !== "asr") ??
    tracks.find((t) => t.languageCode?.startsWith("en")) ??
    tracks.find((t) => !t.languageCode?.startsWith("zh")) ??
    tracks[0] ??
    null
  );
}
