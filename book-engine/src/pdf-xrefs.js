/**
 * [INPUT]: plain PDF page text and structured blocks produced by pdf-layout.js
 * [OUTPUT]: exports extractTextCrossRefs and PdfXrefIndex for forward (body -> figure/table/equation/reference) and reverse (reference -> body citing pages) navigation
 * [POS]: Regex cross-reference supplement for PDFs lacking native Link annotations inside book-engine/src/
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

const REF_PATTERNS = [
  { kind: "figure", re: /\bFig(?:ure)?\.?\s*(\d+[a-z]?)\b/gi },
  { kind: "table", re: /\bTable\s*(\d+[a-z]?)\b/gi },
  { kind: "equation", re: /\bEq(?:uation)?\.?\s*\(?(\d+(?:\.\d+)?)\)?/gi },
  { kind: "section", re: /\bSec(?:tion)?\.?\s*(\d+(?:\.\d+)*)\b/gi },
  { kind: "citation", re: /\[(\d{1,3}(?:\s*[-–,]\s*\d{1,3})*)\]/g },
];

/** Expand citation bracket expressions like "12, 14-16" into individual integer numbers. */
function expandCitationNumbers(expr) {
  const out = [];
  const parts = String(expr || "").split(",");
  for (const part of parts) {
    const trimmed = part.trim();
    const range = /^(\d{1,3})\s*[-–]\s*(\d{1,3})$/.exec(trimmed);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      if (Number.isInteger(a) && Number.isInteger(b) && b >= a && b - a <= 20) {
        for (let n = a; n <= b; n++) out.push(String(n));
      }
    } else if (/^\d{1,3}$/.test(trimmed)) {
      out.push(trimmed);
    }
  }
  return out;
}

/**
 * Extract academic cross-references from page text with character offsets.
 */
export function extractTextCrossRefs(text) {
  const input = String(text || "");
  if (!input) return [];
  const refs = [];
  for (const { kind, re } of REF_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(input)) !== null) {
      const raw = m[0];
      const keyRaw = m[1];
      const ids = kind === "citation" ? expandCitationNumbers(keyRaw) : [keyRaw.toLowerCase()];
      if (!ids.length) continue;
      refs.push({
        kind,
        text: raw,
        id: ids[0],
        ids,
        start: m.index,
        end: m.index + raw.length,
      });
    }
  }
  refs.sort((a, b) => a.start - b.start);
  return refs;
}

/**
 * Lightweight per-document index mapping figure/table/equation captions, section headings,
 * bibliography entries (`[N] ...`), and reverse citation sites (`N -> Set<pageNum>`).
 */
export class PdfXrefIndex {
  constructor() {
    this.targets = new Map(); // `${kind}:${id}` -> { pageNum, rect?, label, snippet }
    this.backrefs = new Map(); // citationNum -> Set<pageNum>
    this.indexedPages = new Set();
  }

  reset() {
    this.targets.clear();
    this.backrefs.clear();
    this.indexedPages.clear();
  }

  indexPage(pageNum, blocks = [], plainText = "") {
    if (this.indexedPages.has(pageNum)) return;
    this.indexedPages.add(pageNum);

    for (const blk of Array.isArray(blocks) ? blocks : []) {
      const txt = String(blk.text || "").trim();
      if (!txt) continue;

      if (blk.kind === "caption") {
        const fig = /^Fig(?:ure)?\.?\s*(\d+[a-z]?)\b/i.exec(txt);
        if (fig) {
          this.targets.set(`figure:${fig[1].toLowerCase()}`, {
            pageNum,
            rect: blk.rect,
            label: `图 ${fig[1]}`,
            snippet: txt.slice(0, 180),
          });
        }
        const tab = /^Table\s*(\d+[a-z]?)\b/i.exec(txt);
        if (tab) {
          this.targets.set(`table:${tab[1].toLowerCase()}`, {
            pageNum,
            rect: blk.rect,
            label: `表 ${tab[1]}`,
            snippet: txt.slice(0, 180),
          });
        }
      }

      if (blk.kind === "formula") {
        const eq = /\(\s*(\d+(?:\.\d+)?)\s*\)\s*$/.exec(txt);
        if (eq) {
          this.targets.set(`equation:${eq[1]}`, {
            pageNum,
            rect: blk.rect,
            label: `公式 (${eq[1]})`,
            snippet: txt.slice(0, 160),
          });
        }
      }

      if (blk.kind === "title") {
        const sec = /^(\d+(?:\.\d+)*)\s+/.exec(txt);
        if (sec) {
          this.targets.set(`section:${sec[1]}`, {
            pageNum,
            rect: blk.rect,
            label: `§${sec[1]} ${txt.slice(0, 40)}`,
            snippet: txt.slice(0, 160),
          });
        }
      }

      if (blk.kind === "reference") {
        const refEntry = /^\[(\d{1,3})\]\s*(.+)/.exec(txt);
        if (refEntry) {
          this.targets.set(`citation:${refEntry[1]}`, {
            pageNum,
            rect: blk.rect,
            label: `参考文献 [${refEntry[1]}]`,
            snippet: refEntry[2].slice(0, 220),
          });
        }
        continue;
      }

      // Record body citation backrefs (skip reference blocks)
      const bodyRefs = extractTextCrossRefs(txt);
      for (const r of bodyRefs) {
        if (r.kind !== "citation") continue;
        for (const id of r.ids) {
          if (!this.backrefs.has(id)) this.backrefs.set(id, new Set());
          this.backrefs.get(id).add(pageNum);
        }
      }
    }

    // Fallback scan on plainText for numbered bibliography entries if blocks were empty
    if ((!blocks || !blocks.length) && plainText) {
      const refLineRe = /^\s*\[(\d{1,3})\]\s+(.{12,})/gm;
      let m;
      while ((m = refLineRe.exec(plainText)) !== null) {
        const key = `citation:${m[1]}`;
        if (!this.targets.has(key)) {
          this.targets.set(key, {
            pageNum,
            rect: null,
            label: `参考文献 [${m[1]}]`,
            snippet: m[2].slice(0, 220),
          });
        }
      }
    }
  }

  resolveTarget(ref) {
    if (!ref || !ref.kind || !ref.id) return null;
    return this.targets.get(`${ref.kind}:${String(ref.id).toLowerCase()}`) || null;
  }

  resolveBackrefs(citationNum) {
    const set = this.backrefs.get(String(citationNum));
    if (!set || !set.size) return [];
    return Array.from(set).sort((a, b) => a - b);
  }
}
