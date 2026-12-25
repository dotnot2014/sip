/**
 * [INPUT]: 网页文档、地址和扩展正文类型。
 * [OUTPUT]: 估算阅读量，识别 PDF 或 arXiv 地址。
 * [POS]: 为伴读和页面导入入口提供正文判断。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { PdfDetectResult, ReadabilityReport, ScannedWordItem } from "./types.ts";

const COMMON_STOPWORDS = new Set([
  "the", "and", "for", "that", "this", "with", "from", "have", "are", "was", "were", "not",
  "but", "you", "your", "our", "their", "about", "into", "more", "can", "will", "just", "what",
  "when", "how", "why", "all", "one", "out", "use", "using", "has", "had", "did", "her", "him",
  "his", "she", "its", "who", "any", "may", "now", "too", "yet", "off", "own", "two", "get",
  "got", "let", "put", "say", "see", "way", "new", "day", "also", "been", "being", "both", "came",
  "come", "could", "does", "done", "each", "even", "here", "know", "like", "make", "many", "most",
  "much", "must", "only", "other", "over", "said", "same", "should", "some", "such", "take",
  "than", "them", "then", "there", "these", "they", "those", "very", "want", "well", "where",
  "which", "while", "would", "don", "doesn", "didn", "won", "isn", "aren", "wasn", "weren",
]);

export function computeReadabilityStats(
  text: string,
  scannedWords: ScannedWordItem[],
  vocabCountOnPage: number,
): ReadabilityReport {
  const unique = new Set<string>();
  const matches = (text ?? "").match(/[A-Za-z][A-Za-z'-]{2,}/g) ?? [];
  for (const raw of matches) {
    const low = raw.toLowerCase().replace(/^[-']+|[-']+$/g, "");
    if (low.length < 3) continue;
    if (COMMON_STOPWORDS.has(low)) continue;
    unique.add(low);
  }
  const uniqueWordCount = unique.size;
  const difficultLemmas = new Set<string>();
  for (const w of scannedWords) {
    if (w.kind === "difficult") {
      difficultLemmas.add((w.lemma || w.surface).toLowerCase());
    }
  }
  const difficultCount = difficultLemmas.size;
  const rawPct =
    uniqueWordCount === 0
      ? 100
      : 100 * (1 - difficultCount / Math.max(1, uniqueWordCount));
  const comprehensionPct = Math.round(Math.min(100, Math.max(5, rawPct)));
  return {
    uniqueWordCount,
    difficultCount,
    vocabHitCount: Math.max(0, vocabCountOnPage),
    comprehensionPct,
  };
}

export function detectPdfOrArxivUrl(
  rawUrl: string,
  contentType?: string,
): PdfDetectResult | null {
  const clean = (rawUrl ?? "").trim();
  if (!clean) return null;
  let u: URL;
  try {
    u = new URL(clean);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;

  const host = u.hostname.toLowerCase();
  const path = u.pathname;

  if (host === "arxiv.org" || host === "www.arxiv.org") {
    const pdfMatch = path.match(/^\/pdf\/([^/?#]+?)(?:\.pdf)?\/?$/i);
    if (pdfMatch) {
      return {
        isPdf: true,
        isArxiv: true,
        pdfUrl: `https://arxiv.org/pdf/${pdfMatch[1]}.pdf`,
        suggestedTitle: `arXiv-${pdfMatch[1]}`,
      };
    }
    const absMatch = path.match(/^\/abs\/([^/?#]+)\/?$/i);
    if (absMatch) {
      return {
        isPdf: true,
        isArxiv: true,
        pdfUrl: `https://arxiv.org/pdf/${absMatch[1]}.pdf`,
        suggestedTitle: `arXiv-${absMatch[1]}`,
      };
    }
  }

  const ctPdf = (contentType ?? "").toLowerCase().includes("application/pdf");
  if (ctPdf || /\.pdf$/i.test(path)) {
    const seg = decodeURIComponent(path.split("/").pop() || "").replace(/\.pdf$/i, "");
    return {
      isPdf: true,
      isArxiv: false,
      pdfUrl: clean,
      suggestedTitle: seg || undefined,
    };
  }

  return null;
}
