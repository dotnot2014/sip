/**
 * [INPUT]: YouTube 的原文轨、翻译轨和可选词级时间。
 * [OUTPUT]: 生成短句时间轴和按时刻查询。
 * [POS]: 播放器和时间轴共用同一套分句。翻译轨只补齐对应的原文。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { CaptionCue } from "./types.ts";

const units = (text: string) => text.replace(/[^\x00-\xff]/gu, "xx").length;
const lengthLimit = 56;
const timeLimit = 4.8;
const stop = /[。！？.!?][”’"')\]]*$/u;

function splitCue(cue: CaptionCue): CaptionCue[] {
  const { text, start, end } = cue;
  const tokens = Array.from(
    text.matchAll(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}][，。、！？：；…]*\s*|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+\s*/gu,
    ),
  );
  if (
    tokens.length < 2 ||
    (units(text) <= lengthLimit && end - start <= timeLimit && !/[.!?。！？]\s+\S/.test(text))
  ) {
    return [{ start, end, text, ...(cue.zh ? { zh: cue.zh } : {}) }];
  }
  // 分词时间优先。没有词级时间的轨道按字符比例分配句长。
  const times = [start];
  const marks = new Map(cue.marks?.map((m) => [m.index, m.at]));
  let anchor = 0;
  for (let i = 1; i <= tokens.length; i++) {
    const at = i === tokens.length ? end : marks.get(tokens[i].index);
    if (at === undefined || at <= times[anchor] || at > end || (at === end && i < tokens.length)) continue;
    const left = tokens[anchor].index;
    const span = (tokens[i]?.index ?? text.length) - left;
    for (let k = anchor + 1; k < i; k++)
      times[k] = times[anchor] + ((at - times[anchor]) * (tokens[k].index - left)) / span;
    times[i] = at;
    anchor = i;
  }
  const rows: CaptionCue[] = [];
  for (let i = 0; i < tokens.length;) {
    let cut = i + 1,
      pause = 0,
      width = 0;
    for (let j = i; j < tokens.length; j++) {
      const word = tokens[j][0].trimEnd();
      width += units(tokens[j][0]);
      if (j > i && (width > lengthLimit || times[j + 1] - times[i] > timeLimit)) {
        const tail = tokens
          .slice(j, j + 3)
          .map((t) => t[0].trim())
          .join(" ");
        if (j - i > 5 && (stop.test(word) || (tail.length < 19 && /[.?!]/.test(tail)))) cut = j - 3;
        else if (pause) cut = pause;
        else if (
          j - i >= 5 &&
          (tokens.length === j + 1 || stop.test(word) || stop.test(tokens[j + 1]?.[0]?.trim() ?? ""))
        )
          cut = j - 2;
        break;
      }
      cut = j + 1;
      if (stop.test(word) && width >= 9 && times[cut] - times[i] >= 0.55) break;
      if (width >= 24 && /[,;:，；：]$/.test(word)) pause = cut;
      if (
        width >= 27 &&
        /^(and|but|so|because|where|when|which|that)$/i.test(tokens[j + 1]?.[0].trim() ?? "")
      )
        pause = cut;
    }
    rows.push({
      start: times[i],
      end: times[cut],
      text: text.slice(tokens[i].index, tokens[cut]?.index).trim(),
    });
    i = cut;
  }
  // 只在确有对齐依据时分配已有译文。其余分句重新逐句翻译。
  if (cue.zh && rows.length === 1) rows[0].zh = cue.zh;
  return rows;
}

export function youtubeTimeline(raw: CaptionCue[], merge: boolean): CaptionCue[] {
  const rows: CaptionCue[] = [];
  for (let i = 0; i < raw.length; i++) {
    const cue = raw[i];
    const text = cue.text.trim();
    const next = raw[i + 1]?.start;
    const end = next > cue.start ? Math.min(cue.end, next) : cue.end;
    if (!text || !Number.isFinite(cue.start + end) || end <= cue.start) continue;
    for (const row of splitCue({ ...cue, text, end })) {
      const prev = rows.at(-1);
      if (
        merge &&
        prev &&
        !stop.test(prev.text) &&
        !prev.zh &&
        !row.zh &&
        row.start - prev.end <= 0.45 &&
        row.end - prev.start <= timeLimit &&
        (units(prev.text) < 22 || units(row.text) < 13) &&
        units(prev.text) + units(row.text) + 1 <= lengthLimit
      ) {
        prev.text += (/[\p{Script=Han}]$/u.test(prev.text) ? "" : " ") + row.text;
        prev.end = row.end;
      } else rows.push(row);
    }
  }
  return rows;
}

export function atTime(cues: CaptionCue[], time: number): number {
  let lo = 0,
    hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo && time < cues[lo - 1].end ? lo - 1 : -1;
}

export class YoutubeTracks {
  original: CaptionCue[] = [];
  chinese: CaptionCue[] = [];
  language = "";
  receive(url: string, id: string, rows: CaptionCue[]): boolean {
    if (!rows.length) return false;
    let p: URLSearchParams;
    try {
      p = new URL(url || "/", "https://www.youtube.com").searchParams;
    } catch {
      return false;
    }
    if (p.has("v") && p.get("v") !== id) return false;
    const lang = p.get("lang") ?? "";
    const tr = p.get("tlang");
    if (tr && !/^zh/i.test(tr)) return false;
    if (tr || (/^zh/i.test(lang) && this.original.length && !/^zh/i.test(this.language))) {
      this.chinese = rows;
    } else {
      if (this.language.startsWith("en") && !lang.startsWith("en")) return false;
      if (this.language.startsWith("zh") && !lang.startsWith("zh")) this.chinese = this.original;
      this.language = lang;
      this.original = rows;
    }
    return this.original.length > 0;
  }
  timeline(merge: boolean) {
    const cues = youtubeTimeline(this.original, merge && !this.chinese.length);
    for (const cue of cues) {
      if (this.language.startsWith("zh")) continue;
      const match = this.chinese[atTime(this.chinese, cue.start + 0.04)];
      if (
        match &&
        Math.abs(match.start - cue.start) < 0.18 &&
        Math.abs(
          Math.min(match.end, this.chinese[atTime(this.chinese, cue.start + 0.04) + 1]?.start ?? Infinity) -
            cue.end,
        ) < 0.6 &&
        units(match.text) <= 66
      )
        cue.zh = match.text;
    }
    return cues;
  }
}
