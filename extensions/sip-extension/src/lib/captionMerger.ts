/**
 * [INPUT]: 按时间排列的字幕行和可选生词词表。
 * [OUTPUT]: 合并碎片字幕并选出适合填空的词。
 * [POS]: 为视频网站字幕传输后的练习界面提供纯文本处理。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { CaptionCue } from "./types.ts";

const STOPWORDS = new Set([
  "about", "above", "after", "again", "against", "because", "before", "being", "below", "between",
  "could", "during", "every", "first", "found", "great", "having", "might", "never", "other",
  "shall", "should", "since", "small", "sound", "still", "study", "their", "there", "these",
  "thing", "think", "those", "three", "under", "until", "using", "where", "which", "while",
  "world", "would", "years", "hello", "welcome", "today", "going", "really", "actually",
]);

/**
 * Merges fragmented auto-generated subtitle cues (e.g. YouTube ASR) into natural sentences
 * for vastly better translation readability and phrasing.
 */
export function mergeFragmentedCues(cues: CaptionCue[]): CaptionCue[] {
  if (!Array.isArray(cues) || cues.length <= 1) return cues ? [...cues] : [];
  const merged: CaptionCue[] = [];
  let cur: CaptionCue = { ...cues[0] };

  for (let i = 1; i < cues.length; i += 1) {
    const next = cues[i];
    const curText = cur.text.trim();
    const nextText = next.text.trim();
    if (!nextText) continue;

    const endsSentence = /[.!?。！？]["'”’)\]]*$/.test(curText);
    const gap = next.start - cur.end;
    const combinedLen = curText.length + 1 + nextText.length;
    const combinedDur = next.end - cur.start;

    if (!endsSentence && gap <= 1.2 && combinedLen <= 140 && combinedDur <= 11) {
      cur = {
        start: cur.start,
        end: Math.max(cur.end, next.end),
        text: `${curText} ${nextText}`.replace(/\s+/g, " ").trim(),
        zh: cur.zh && next.zh ? `${cur.zh}${next.zh}` : undefined,
      };
    } else {
      merged.push(cur);
      cur = { ...next };
    }
  }
  merged.push(cur);
  return merged;
}

/**
 * Picks 1-2 target words from a subtitle cue for Cloze dictation practice.
 * Prefers saved vocab words first, otherwise longest meaningful content word (>= 5 letters).
 */
export function pickClozeWords(sentence: string, vocabSet?: Set<string>): string[] {
  const tokens = (sentence ?? "").match(/[A-Za-z][A-Za-z'-]{2,}/g) ?? [];
  const unique = [...new Set(tokens.map((t) => t.replace(/^['-]+|['-]+$/g, "")))];
  if (unique.length === 0) return [];

  if (vocabSet && vocabSet.size > 0) {
    const saved = unique.filter((w) => vocabSet.has(w.toLowerCase()));
    if (saved.length > 0) return saved.slice(0, 2);
  }

  const content = unique
    .filter((w) => w.length >= 5 && !STOPWORDS.has(w.toLowerCase()))
    .sort((a, b) => b.length - a.length);
  if (content.length > 0) return content.slice(0, 1);

  return unique.sort((a, b) => b.length - a.length).slice(0, 1);
}
