/**
 * [INPUT]: wechatLinks 解包微信跳转链接。depends on ChatTurn, EpisodeDetail, RssArticle from ../types and timedLines, subtitleCoverage, subtitleExportSummary from ../store/study
 * [OUTPUT]: 为原生 pdf_fonts 预留样式位置。仅允许内嵌字体。exports pdfSavedMessage, pdfErrorMessage, PdfFont, escapeHtml, markdownToPrintHtml, sanitizeArticleHtmlForPrint, buildPdfHtml, buildEpisodePdfHtml, buildTranscriptPdfHtml, buildChatPdfHtml, buildArticlePdfHtml
 * [POS]: Script-free editorial A4 PDF HTML builder for Sip articles, deep-reads, guides, transcripts, and Q&A exports
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ChatTurn, EpisodeDetail, RssArticle } from "../types";
import { timedLines, subtitleCoverage, subtitleExportSummary, type Display } from "../store/study";
import { rewriteWechatLinkProxyHtml } from "./wechatLinks";

export type PdfFont = "kai" | "serif" | "sans";

export function pdfSavedMessage(path: string): string {
  return `已导出 PDF：${path.split(/[\\/]/).pop() || path}`;
}

export function pdfErrorMessage(error: unknown): string {
  const reason = String(error).replace(/^Error:\s*/i, "").trim();
  return reason ? `导出 PDF 失败：${reason}` : "导出 PDF 失败，请重试";
}

const INLINE =
  /(\*\*[^*]+\*\*|\*(?!\s)[^*]+(?<!\s)\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|\[E\d+(?:\s*@\s*\d{1,2}:\d{2}(?::\d{2})?)?\]|\[\d{1,2}:\d{2}(?::\d{2})?(?:\s*[-–~至]\s*\d{1,2}:\d{2}(?::\d{2})?)?\](?:\s*[-–~至]\s*\[\d{1,2}:\d{2}(?::\d{2})?\])?)/g;

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) =>
    ch === "&"
      ? "&amp;"
      : ch === "<"
        ? "&lt;"
        : ch === ">"
          ? "&gt;"
          : ch === '"'
            ? "&quot;"
            : "&#39;"
  );
}

function validClock(text: string): boolean {
  const parts = text.split(":").map(Number);
  return parts.length >= 2 && parts.length <= 3 && parts.every((p) => Number.isFinite(p));
}

function formatClockBrief(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(r)}` : `${two(m)}:${two(r)}`;
}

function fontStackFor(font: PdfFont): string {
  switch (font) {
    case "kai":
      return '"LXGW WenKai", "Kaiti SC", "STKaiti", "Noto Serif SC", "KaiTi", "Microsoft YaHei", serif';
    case "serif":
      return '"Noto Serif SC", "Source Han Serif SC", Georgia, "SimSun", "Microsoft YaHei", serif';
    default:
      return '"Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", "Microsoft YaHei", sans-serif';
  }
}

function formatInlineHtml(text: string): string {
  return text
    .split(INLINE)
    .map((part) => {
      if (part.startsWith("**") && part.endsWith("**")) {
        return `<strong>${escapeHtml(part.slice(2, -2))}</strong>`;
      }
      if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
        return `<em>${escapeHtml(part.slice(1, -1))}</em>`;
      }
      if (part.startsWith("`") && part.endsWith("`")) {
        return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
      }
      const linkMatch = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
      if (linkMatch) {
        return `<a href="${escapeHtml(linkMatch[2])}">${escapeHtml(linkMatch[1])}</a>`;
      }
      if (part.startsWith("[")) {
        const stamps = [...part.matchAll(/\b(\d{1,2}:\d{2}(?::\d{2})?)\b/g)]
          .map((m) => m[1])
          .filter(validClock);
        if (stamps.length >= 2) {
          return `<span class="ts-range"><span class="ts">${stamps[0]}</span><span class="ts-dash">–</span><span class="ts">${stamps[1]}</span></span>`;
        }
        if (stamps.length === 1) {
          return `<span class="ts">${stamps[0]}</span>`;
        }
      }
      return escapeHtml(part);
    })
    .join("");
}

/** Converts Markdown into script-free print HTML with soft rounded blockquotes (zero left vertical bar). */
export function markdownToPrintHtml(
  md: string,
  opts: { editorial?: boolean; stripFirstH1?: boolean } = {}
): string {
  const { editorial = false, stripFirstH1 = false } = opts;
  const blocks: string[] = [];
  let list: string[] = [];
  let ordered = false;
  let timeline = true;
  let rows: string[][] = [];
  let quoteLines: string[] = [];
  let sawTitle = false;
  let deckUsed = false;
  let strippedH1 = false;
  let inCode = false;
  let codeLines: string[] = [];

  const flushCode = () => {
    if (!codeLines.length && !inCode) return;
    blocks.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
    codeLines = [];
  };

  const flushQuote = () => {
    if (!quoteLines.length) return;
    const isDeck = editorial && sawTitle && !deckUsed;
    if (isDeck) deckUsed = true;
    const body: string[] = [];
    let by: string | null = null;
    for (let j = 0; j < quoteLines.length; j++) {
      const q = quoteLines[j].trim();
      if (!q) continue;
      if (j === quoteLines.length - 1 && quoteLines.length > 1 && /^(?:——|—|--)\s*\S/.test(q)) {
        by = q.replace(/^(?:——|—|--)\s*/, "");
      } else {
        body.push(q);
      }
    }
    if (body.length || by) {
      const cls = isDeck ? ' class="ed-deck"' : "";
      const ps = body.map((q) => `<p>${formatInlineHtml(q)}</p>`).join("");
      const foot = by ? `<footer class="ed-quote-by">— ${formatInlineHtml(by)}</footer>` : "";
      blocks.push(`<blockquote${cls}>${ps}${foot}</blockquote>`);
    }
    quoteLines = [];
  };

  const flushTable = () => {
    if (!rows.length) return;
    const [head, ...body] = rows;
    const ths = head.map((c) => `<th>${formatInlineHtml(c)}</th>`).join("");
    const trs = body
      .map((r) => `<tr>${r.map((c) => `<td>${formatInlineHtml(c)}</td>`).join("")}</tr>`)
      .join("");
    blocks.push(`<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`);
    rows = [];
  };

  const flush = () => {
    flushTable();
    flushQuote();
    if (list.length) {
      const tag = ordered ? "ol" : "ul";
      const cls = timeline ? ' class="timeline"' : "";
      blocks.push(`<${tag}${cls}>${list.join("")}</${tag}>`);
    }
    list = [];
    timeline = true;
  };

  for (const raw of md.split("\n")) {
    const line = raw.trimEnd();
    if (line.trim().startsWith("```")) {
      if (inCode) {
        flushCode();
        inCode = false;
      } else {
        flush();
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(raw);
      continue;
    }
    if (line.trim().startsWith(">")) {
      flushTable();
      if (list.length) flush();
      quoteLines.push(line.trim().replace(/^>\s?/, ""));
      continue;
    }
    flushQuote();

    const cells = line.trim().match(/^\|(.*)\|$/);
    if (cells) {
      if (list.length) flush();
      if (!/^[\s|:-]+$/.test(cells[1])) {
        rows.push(cells[1].split("|").map((c) => c.trim()));
      }
      continue;
    }
    flushTable();

    const bullet = line.match(/^\s*(?:[-*•]|(\d+)[.)、])\s+(.*)$/);
    if (bullet) {
      const isOrdered = Boolean(bullet[1]);
      if (list.length && isOrdered !== ordered) flush();
      ordered = isOrdered;
      const stamped = /^\[\d{1,2}:\d{2}/.test(bullet[2]);
      timeline &&= stamped;
      list.push(`<li${stamped ? ' class="ts-item"' : ""}>${formatInlineHtml(bullet[2])}</li>`);
      continue;
    }

    flush();
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      if (level === 1 && stripFirstH1 && !strippedH1) {
        strippedH1 = true;
        sawTitle = true;
        continue;
      }
      const tag = level === 1 ? "h2" : level === 2 ? "h2" : level === 3 ? "h3" : "h4";
      sawTitle = true;
      blocks.push(`<${tag}>${formatInlineHtml(heading[2])}</${tag}>`);
      continue;
    }
    if (/^[-*_]{3,}$/.test(line.trim())) {
      blocks.push("<hr>");
      continue;
    }
    if (line.trim()) {
      blocks.push(`<p>${formatInlineHtml(line.trim())}</p>`);
    }
  }

  flushCode();
  flush();
  return blocks.join("\n");
}

/** Strips scripts, styles, iframes, and inline event handlers before embedding article HTML in print PDF. */
export function sanitizeArticleHtmlForPrint(
  rawHtml: string,
  baseUrl?: string | null
): string {
  const sanitized = rawHtml
    .replace(/<(?:base|meta|link)\b[^>]*>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "");
  return rewriteWechatLinkProxyHtml(sanitized, baseUrl);
}

export function buildPdfHtml(opts: {
  title: string;
  meta?: string[];
  sourceUrl?: string;
  bodyHtml: string;
  font?: PdfFont;
}): string {
  const { title, meta = [], sourceUrl, bodyHtml, font = "kai" } = opts;
  const cleanMeta = meta.map((m) => m.trim()).filter(Boolean);
  const metaHtml = cleanMeta.length
    ? `<div class="pdf-meta">${cleanMeta.map((m) => `<span>${escapeHtml(m)}</span>`).join("")}</div>`
    : "";
  const footSource = sourceUrl
    ? `<div class="pdf-foot"><span>Sip · 细品</span><span class="pdf-foot-url">${escapeHtml(sourceUrl)}</span></div>`
    : `<div class="pdf-foot"><span>Sip · 细品</span></div>`;

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src https: http: data:; font-src data:; style-src 'unsafe-inline'">
  <title>${escapeHtml(title)}</title>
  <style>
    @page { size: A4; margin: 15.5mm; }
    * { box-sizing: border-box; }
    html {
      color: #18181b;
      background: #ffffff;
      font: 10.6pt/1.72 ${fontStackFor(font)};
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    body {
      margin: 0;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .pdf-head {
      padding-bottom: 12pt;
      margin-bottom: 16pt;
      border-bottom: 0.75pt solid #e4e4e7;
    }
    .pdf-head h1 {
      margin: 0 0 6pt;
      font-size: 19pt;
      font-weight: 700;
      line-height: 1.32;
      letter-spacing: -0.01em;
      color: #111827;
    }
    .pdf-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 4pt 10pt;
      font-size: 9pt;
      color: #71717a;
      font-variant-numeric: tabular-nums;
    }
    .pdf-meta > span + span::before {
      content: "·";
      margin-right: 10pt;
      color: #d4d4d8;
    }
    h2, h3, h4 {
      color: #111827;
      line-height: 1.38;
      break-after: avoid;
      page-break-after: avoid;
      margin: 15pt 0 6pt;
    }
    h2 { font-size: 13.5pt; font-weight: 700; }
    h3 { font-size: 11.8pt; font-weight: 650; }
    h4 { font-size: 10.8pt; font-weight: 650; }
    p {
      margin: 0 0 8.5pt;
      orphans: 2;
      widows: 2;
    }
    img {
      max-width: 100%;
      height: auto;
      border-radius: 6pt;
      margin: 8pt 0;
      break-inside: avoid;
    }
    blockquote {
      margin: 10pt 0;
      padding: 8.5pt 12pt;
      border: 0.5pt solid #e7e4dd;
      border-radius: 8pt;
      background: #f6f5f2;
      color: #3f3f46;
      break-inside: avoid;
    }
    blockquote p:last-child { margin-bottom: 0; }
    blockquote.ed-deck {
      background: #f8f7f4;
      color: #27272a;
      font-size: 11pt;
    }
    .ed-quote-by {
      margin-top: 5pt;
      font-size: 9.2pt;
      color: #71717a;
      text-align: right;
    }
    ul, ol {
      margin: 6pt 0 10pt;
      padding-left: 16pt;
    }
    li { margin: 3pt 0; }
    ul.timeline, ol.timeline {
      list-style: none;
      padding-left: 0;
    }
    li.ts-item {
      margin: 5pt 0;
      break-inside: avoid;
    }
    .ts {
      display: inline-block;
      padding: 0.5pt 4.5pt;
      margin: 0 2pt;
      border-radius: 3pt;
      background: #f4ece7;
      color: #b44508;
      font-size: 8.5pt;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      vertical-align: baseline;
    }
    .ts-range { display: inline-flex; align-items: center; gap: 1pt; }
    .ts-dash { color: #a1a1aa; font-size: 8.5pt; }
    code {
      padding: 1pt 4pt;
      border-radius: 3pt;
      background: #f4f4f5;
      font-size: 9.2pt;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    pre {
      margin: 8pt 0 10pt;
      padding: 8pt 10pt;
      border-radius: 5pt;
      background: #f4f4f5;
      white-space: pre-wrap;
      break-inside: avoid;
      font-size: 9pt;
      line-height: 1.5;
    }
    pre code { padding: 0; background: none; font-size: inherit; }
    hr {
      border: 0;
      border-top: 0.75pt solid #e4e4e7;
      margin: 14pt 0;
    }
    a {
      color: #b44508;
      text-decoration: none;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      margin: 10pt 0;
      font-size: 9.4pt;
    }
    thead { display: table-header-group; }
    tr { break-inside: avoid; }
    th, td {
      border: 0.75pt solid #d4d4d8;
      padding: 5pt 6pt;
      text-align: left;
      vertical-align: top;
    }
    th {
      background: #f4f4f5;
      font-weight: 600;
    }
    .cue {
      padding: 6pt 0;
      border-bottom: 0.5pt solid #ecebe6;
      break-inside: avoid;
    }
    .cue-time {
      font-size: 8.5pt;
      font-weight: 600;
      color: #b44508;
      font-variant-numeric: tabular-nums;
      margin-bottom: 2pt;
    }
    .cue-orig { margin: 0 0 2pt; color: #18181b; }
    .cue-zh { margin: 0; color: #52525b; }
    .chat-turn {
      margin: 10pt 0;
      padding: 9pt 12pt;
      border-radius: 8pt;
      background: #fafaf9;
      border: 0.5pt solid #e7e5e4;
      break-inside: avoid;
    }
    .chat-turn.user {
      background: #fdf8f4;
      border-color: #f3decb;
    }
    .chat-role {
      font-size: 8.5pt;
      font-weight: 700;
      color: #71717a;
      margin-bottom: 4pt;
    }
    .pdf-foot {
      margin-top: 18pt;
      padding-top: 8pt;
      border-top: 0.5pt solid #e4e4e7;
      display: flex;
      justify-content: space-between;
      gap: 12pt;
      font-size: 8.5pt;
      color: #a1a1aa;
    }
    .pdf-foot-url {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 72%;
    }
    /*sip-pdf-fonts*/
  </style>
</head>
<body>
  <header class="pdf-head">
    <h1>${escapeHtml(title)}</h1>
    ${metaHtml}
  </header>
  <main>${bodyHtml}</main>
  ${footSource}
</body>
</html>`;
}

export function buildEpisodePdfHtml(
  detail: EpisodeDetail,
  kind: "deep" | "guide",
  markdown: string,
  font: PdfFont = "kai"
): string {
  const ep = detail.episode;
  const label = kind === "deep" ? "精读长文" : "AI 导读";
  const bodyHtml = markdownToPrintHtml(markdown, { editorial: true, stripFirstH1: true });
  return buildPdfHtml({
    title: ep.title,
    meta: [ep.showTitle || "", label].filter(Boolean),
    sourceUrl: ep.link || undefined,
    bodyHtml,
    font,
  });
}

export function buildTranscriptPdfHtml(
  detail: EpisodeDetail,
  display: Display = "both",
  font: PdfFont = "kai"
): string {
  const ep = detail.episode;
  const segs = timedLines(detail);
  const info = subtitleExportSummary(subtitleCoverage(detail), display);
  const items = segs
    .map((seg, i) => {
      const orig = display !== "zh" ? seg.text.trim() : "";
      const zh = display !== "orig" ? (detail.zh?.[i] ?? "").trim() : "";
      if (!orig && !zh) return "";
      const speaker = seg.speaker ? ` · ${escapeHtml(seg.speaker)}` : "";
      return `<div class="cue">
        <div class="cue-time">${formatClockBrief(seg.start)}${speaker}</div>
        ${orig ? `<p class="cue-orig">${escapeHtml(orig)}</p>` : ""}
        ${zh ? `<p class="cue-zh">${escapeHtml(zh)}</p>` : ""}
      </div>`;
    })
    .filter(Boolean)
    .join("\n");
  return buildPdfHtml({
    title: ep.title,
    meta: [ep.showTitle || "", info.label, `${info.count} 句`, info.partial ? `${info.paired} 句有对照` : ""].filter(Boolean),
    sourceUrl: ep.link || undefined,
    bodyHtml: items || "<p>暂无字幕内容。</p>",
    font,
  });
}

export function buildChatPdfHtml(
  title: string,
  subtitle: string,
  turns: ChatTurn[],
  sourceUrl?: string | null,
  font: PdfFont = "kai"
): string {
  const bodyHtml = turns
    .map((t) => {
      const roleLabel =
        t.role === "user" ? "提问" : t.model ? `AI 回答 · ${t.model}` : "AI 回答";
      const cls = t.role === "user" ? "chat-turn user" : "chat-turn";
      return `<div class="${cls}">
        <div class="chat-role">${escapeHtml(roleLabel)}</div>
        ${markdownToPrintHtml(t.content)}
      </div>`;
    })
    .join("\n");
  return buildPdfHtml({
    title: `${title} · AI 问答`,
    meta: [subtitle, `${turns.length} 条对话`].filter(Boolean),
    sourceUrl: sourceUrl || undefined,
    bodyHtml,
    font,
  });
}

export function buildArticlePdfHtml(
  article: RssArticle,
  opts: { bodyHtml?: string; zhMarkdown?: string | null; font?: PdfFont } = {}
): string {
  const { bodyHtml, zhMarkdown, font = "kai" } = opts;
  const mainHtml = zhMarkdown
    ? markdownToPrintHtml(zhMarkdown, { editorial: true })
    : bodyHtml
      ? sanitizeArticleHtmlForPrint(bodyHtml, article.link)
      : article.contentHtml
        ? sanitizeArticleHtmlForPrint(article.contentHtml, article.link)
        : `<p>${escapeHtml(article.summary || "")}</p>`;
  return buildPdfHtml({
    title: article.title,
    meta: [article.sourceName || "", article.published || ""].filter(Boolean),
    sourceUrl: article.link || undefined,
    bodyHtml: mainHtml,
    font,
  });
}
