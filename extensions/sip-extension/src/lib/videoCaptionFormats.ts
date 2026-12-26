/**
 * [INPUT]: 视频元素提供查词截图。视频平台的字幕文本或可选轨道信息。
 * [OUTPUT]: 按尺寸限制生成视频截图。保留 JSON3 的词级起点。把 JSON3、XML、VTT、TTML 和 B 站字幕转换为统一时轴，选择优先轨道。
 * [POS]: 字幕控制器共用的格式解析。播放器与网络请求由调用方负责。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { CaptionCue, VocabIndexItem } from "./types.ts";

interface Json3Event {
  tStartMs?: number;
  dDurationMs?: number;
  segs?: Array<{ utf8?: string; tOffsetMs?: number }>;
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
    const start = (ev.tStartMs ?? 0) / 1000;
    const end = start + Math.max(.08, (ev.dDurationMs ?? 2500) / 1000);
    const marks = [];
    let text = "";
    for (const seg of ev.segs) {
      const part = (seg.utf8 ?? "").replace(/\s+/g," ");
      const chunk = !text || text.endsWith(" ") ? part.trimStart() : part;
      if (chunk.trim() && typeof seg.tOffsetMs === "number") {
        marks.push({ index:text.length + (chunk.startsWith(" ") ? 1 : 0), at:start+seg.tOffsetMs/1000 });
      }
      text += chunk;
    }
    if (text.trim()) cues.push({ start, end, text:text.trim(), ...(marks.length ? {marks} : {}) });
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

export function extractJsonObjectAfter(source: string, marker: string): string | null {
  const markerIdx = source.indexOf(marker);
  if (markerIdx < 0) return null;
  const start = source.indexOf("{", markerIdx + marker.length);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return null;
}

export function stripTranscriptTimestamps(transcript: string): string {
  return (transcript || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\[\d{1,2}:\d{2}(?::\d{2})?\]\s*/, "").trim())
    .filter(Boolean)
    .join("\n");
}

function addWordCandidates(token: string, set: Set<string>): void {
  const low = token.toLowerCase();
  if (!low) return;
  set.add(low);
  if (low.length > 4 && low.endsWith("ies")) set.add(low.slice(0, -3) + "y");
  if (low.length > 4 && low.endsWith("es")) set.add(low.slice(0, -2));
  if (low.length > 3 && low.endsWith("s") && !low.endsWith("ss")) set.add(low.slice(0, -1));
  if (low.length > 4 && low.endsWith("ied")) set.add(low.slice(0, -3) + "y");
  if (low.length > 4 && low.endsWith("ed")) {
    set.add(low.slice(0, -2));
    set.add(low.slice(0, -1));
  }
  if (low.length > 5 && low.endsWith("ing")) {
    set.add(low.slice(0, -3));
    set.add(low.slice(0, -3) + "e");
  }
}

export function matchVocabInText(text: string, items: Iterable<VocabIndexItem>): VocabIndexItem[] {
  const clean = stripTranscriptTimestamps(text);
  if (!clean) return [];
  const rawTokens = clean.match(/[A-Za-z][A-Za-z'-]*/g) ?? [];
  if (rawTokens.length === 0) return [];
  const tokenSet = new Set<string>();
  for (const tok of rawTokens) {
    addWordCandidates(tok, tokenSet);
  }
  const lowText = clean.toLowerCase();
  const seen = new Set<string>();
  const matched: VocabIndexItem[] = [];
  for (const it of items) {
    const word = (it?.word || "").trim().toLowerCase();
    if (!word || seen.has(word) || it.mastered) continue;
    const candidates = [word, ...(Array.isArray(it.forms) ? it.forms.map((f) => (f || "").trim().toLowerCase()).filter(Boolean) : [])];
    let hit = false;
    for (const cand of candidates) {
      if (cand.includes(" ")) {
        const escaped = cand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        if (new RegExp(`\\b${escaped}\\b`, "i").test(lowText)) {
          hit = true;
          break;
        }
      } else if (tokenSet.has(cand)) {
        hit = true;
        break;
      }
    }
    if (hit) {
      seen.add(word);
      matched.push(it);
    }
  }
  return matched;
}

export function captureVideoFrame(video: HTMLVideoElement | null): string | undefined {
  if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return undefined;
  try {
    const targetW = Math.min(360, video.videoWidth);
    const scale = targetW / video.videoWidth;
    const targetH = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(video, 0, 0, targetW, targetH);
    const webp = canvas.toDataURL("image/webp", 0.72);
    if (webp.startsWith("data:image/webp") && webp.length <= 64_000) return webp;
    const jpg = canvas.toDataURL("image/jpeg", 0.68);
    if (jpg.startsWith("data:image/jpeg") && jpg.length <= 64_000) return jpg;
    return undefined;
  } catch {
    return undefined;
  }
}
