/**
 * [INPUT]: PDF.js TextLayer 读取缓存的文本、字体与页坐标。qiaomu-reader 提供 CMaps 和 WASM。Foliate、Marked 与文本解析器加载其他书籍。book-engine.css 和系统滚动条决定可视范围。
 * [OUTPUT]: PDF 按页加载笔迹和文本框，向宿主提交变更。通过 window.nsh.postMessage 通知宿主。PDF 选区遵循原字宽和行尾。PDF 封面跳过近纯白画布避免保存解码失败页。文本章节按受限 HTML 加载。换页前清除旧页偏移。videoChapterReady 单独返回当前章。视频任务独立于普通问答的长度预算。
 * [POS]: WKWebView 与 WebView2 的离线阅读画布。支持 EPUB、PDF、MOBI、AZW3、FB2、CBZ、Markdown、TXT 和 HTML。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "foliate-js/view.js";
import { Overlayer } from "foliate-js/overlayer.js";
import { searchMatcher } from "foliate-js/search.js";
import { textWalker } from "foliate-js/text-walker.js";
import { Marked } from "marked";
import { render as renderPeleMermaid } from "../../src/vendor/pele.js";
import { getDocument, TextLayer } from "pdfjs-dist/legacy/build/pdf.mjs";
import { WorkerMessageHandler } from "pdfjs-dist/legacy/build/pdf.worker.mjs";
import { PDF_CMAP_OPTIONS } from "../../../qiaomu-reader/src/pdf-cmaps.js";
import { buildPdfObjectColors } from "./pdf-theme.js";
import { buildAnnotatedPdfBytes } from "./pdf-annot-export.js";
import { PdfFourViewController } from "./pdf-bilingual-view.js";
import { PdfMarkupController } from "./pdf-markup.js";
import { extractPdfPageBlocks } from "./pdf-layout.js";
import { PdfXrefIndex, extractTextCrossRefs } from "./pdf-xrefs.js";
import {
  packPdfDocumentContext,
  pdfPageKind,
  pdfPageTextForAi,
} from "../../../qiaomu-reader/src/pdf-page-mode.js";
import { sentenceAround } from "../../../qiaomu-reader/src/lookup.js";
import { READER_THEMES } from "../../../qiaomu-reader/src/reader-themes.js";
// 保留 Calibre 的空行节点，避免改变 EPUB 定位。仅标记空白的单行段落。
function markEpubSpacerParagraphs(doc) {
  for (const paragraph of doc.querySelectorAll("p[style]")) {
    if (paragraph.style.height === "1em" && !paragraph.children.length && !paragraph.textContent.trim()) {
      paragraph.setAttribute("data-qbr-epub-spacer", "");
    }
  }
}

// In-process PDF.js worker — 100% offline, zero external worker URLs.
globalThis.pdfjsWorker = { WorkerMessageHandler };

// ── Sip 5-color highlight palette (matches src/utils/textHighlights.ts & WeRead 1:1) ──
const HIGHLIGHT_FILLS = {
  amber: "rgba(245, 196, 81, 0.36)",
  yellow: "rgba(245, 196, 81, 0.36)",
  rose: "rgba(239, 68, 68, 0.24)",
  coral: "rgba(235, 114, 102, 0.30)",
  red: "rgba(239, 68, 68, 0.24)",
  violet: "rgba(139, 92, 246, 0.26)",
  purple: "rgba(139, 92, 246, 0.26)",
  emerald: "rgba(16, 185, 129, 0.28)",
  sage: "rgba(116, 179, 138, 0.32)",
  green: "rgba(116, 179, 138, 0.32)",
  sky: "rgba(59, 130, 246, 0.26)",
  blue: "rgba(110, 166, 224, 0.30)",
};

const HIGHLIGHT_STROKES = {
  amber: "#D97706",
  yellow: "#D97706",
  rose: "#DC2626",
  coral: "#DC2626",
  red: "#DC2626",
  violet: "#7C3AED",
  purple: "#7C3AED",
  emerald: "#059669",
  sage: "#059669",
  green: "#059669",
  sky: "#2563EB",
  blue: "#2563EB",
};

function isCanvasBlankWhite(ctx, width, height) {
  if (!ctx || width <= 0 || height <= 0) return true;
  const data = ctx.getImageData(0, 0, width, height).data;
  let nonWhite = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] >= 16 && (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245)) {
      nonWhite++;
    }
  }
  return nonWhite * 2000 < width * height;
}

function makeWavyDataUri(color) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="6" viewBox="0 0 12 6"><path d="M0 3.5 Q 3 0.6 6 3.5 T 12 3.5" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

function showNoteTooltip(targetRect, noteText) {
  if (!noteText) return;
  let tip = document.getElementById("sip-note-tooltip");
  if (!tip) {
    tip = document.createElement("div");
    tip.id = "sip-note-tooltip";
    document.body.appendChild(tip);
  }
  tip.textContent = noteText;
  tip.style.display = "block";
  tip.style.opacity = "0";
  const tipRect = tip.getBoundingClientRect();
  const cx = targetRect.left + (targetRect.width || 0) / 2;
  const left = Math.min(Math.max(12, cx - tipRect.width / 2), window.innerWidth - tipRect.width - 12);
  let top = targetRect.top - tipRect.height - 12;
  let place = "above";
  if (top < 12) {
    top = (targetRect.bottom ?? targetRect.top + (targetRect.height || 0)) + 12;
    place = "below";
  }
  tip.classList.remove("sip-tip-above", "sip-tip-below");
  tip.classList.add(place === "above" ? "sip-tip-above" : "sip-tip-below");
  tip.style.setProperty("--sip-tip-tail", `${Math.max(16, Math.min(tipRect.width - 16, cx - left))}px`);
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
  tip.style.opacity = "1";
}

function hideNoteTooltip() {
  const tip = document.getElementById("sip-note-tooltip");
  if (tip) {
    tip.style.opacity = "0";
    tip.style.display = "none";
  }
}

function showBoundaryHint(msg) {
  let el = document.getElementById("sip-boundary-hint");
  if (!el) {
    el = document.createElement("div");
    el.id = "sip-boundary-hint";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.style.opacity = "1";
  clearTimeout(showBoundaryHint._timer);
  showBoundaryHint._timer = setTimeout(() => {
    if (el) el.style.opacity = "0";
  }, 1900);
}

function openBookLightbox(src) {
  if (!src) return;
  document.getElementById("sip-lightbox")?.remove();
  const overlay = document.createElement("div");
  overlay.id = "sip-lightbox";
  const img = document.createElement("img");
  img.src = src;
  let scale = 1;
  overlay.appendChild(img);

  const saveBtn = document.createElement("button");
  saveBtn.className = "sip-lightbox-save";
  saveBtn.textContent = "保存图片";
  saveBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      if (src.startsWith("data:image/")) {
        postToHost("saveBookImage", { src, dataUrl: src });
        return;
      }
      const c = document.createElement("canvas");
      c.width = img.naturalWidth || 1;
      c.height = img.naturalHeight || 1;
      c.getContext("2d").drawImage(img, 0, 0);
      postToHost("saveBookImage", { src, dataUrl: c.toDataURL("image/png") });
    } catch {
      postToHost("saveBookImage", { src, dataUrl: "" });
    }
  });
  overlay.appendChild(saveBtn);

  overlay.addEventListener("wheel", (e) => {
    e.preventDefault();
    scale = Math.min(4, Math.max(0.5, scale + (e.deltaY < 0 ? 0.16 : -0.16)));
    img.style.transform = `scale(${scale})`;
  }, { passive: false });
  overlay.addEventListener("click", (e) => {
    if (e.target === saveBtn) return;
    e.preventDefault();
    e.stopPropagation();
    overlay.remove();
  });
  document.body.appendChild(overlay);
}

function extractSelectionContext(range, selectedText) {
  const maxLen = 90;
  let before = "";
  let after = "";
  try {
    const block = range.startContainer?.parentElement?.closest("p,li,blockquote,h1,h2,h3,h4,div") || range.startContainer?.parentElement;
    if (block) {
      const full = (block.textContent || "").replace(/\s+/g, " ").trim();
      const idx = full.indexOf(selectedText.slice(0, 20));
      if (idx >= 0) {
        before = full.slice(Math.max(0, idx - maxLen), idx).trim();
        after = full.slice(idx + selectedText.length, idx + selectedText.length + maxLen).trim();
      }
      if (before.length < 24 && block.previousElementSibling) {
        const prev = (block.previousElementSibling.textContent || "").replace(/\s+/g, " ").trim();
        if (prev) before = `${prev.slice(-maxLen)} ${before}`.trim().slice(-maxLen);
      }
      if (after.length < 24 && block.nextElementSibling) {
        const next = (block.nextElementSibling.textContent || "").replace(/\s+/g, " ").trim();
        if (next) after = `${after} ${next.slice(0, maxLen)}`.trim().slice(0, maxLen);
      }
    }
  } catch {}
  return { contextBefore: before, contextAfter: after };
}

function matchingOcrLineRects(sentence, lines, width, height, progressRatio = 0) {
  if (!Array.isArray(lines) || !lines.length) return [];
  const needle = String(sentence || "").replace(/\s+/g, "").toLowerCase();
  if (needle.length < 2) return [];
  let haystack = "";
  const lineMap = [];
  for (let i = 0; i < lines.length; i++) {
    const txt = String(lines[i]?.text || "").replace(/\s+/g, "").toLowerCase();
    for (let j = 0; j < txt.length; j++) {
      haystack += txt[j];
      lineMap.push(i);
    }
  }
  if (!haystack) return [];
  const candidates = [];
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx < 0) break;
    candidates.push([idx, idx + needle.length]);
    from = idx + needle.length;
  }
  let match = null;
  if (candidates.length) {
    const total = Math.max(1, haystack.length);
    match = candidates.reduce((best, cur) => {
      const bp = best[0] / total;
      const cp = cur[0] / total;
      return Math.abs(cp - progressRatio) < Math.abs(bp - progressRatio) ? cur : best;
    });
  } else if (needle.length > 8) {
    const prefix = needle.slice(0, Math.min(14, needle.length));
    const idx = haystack.indexOf(prefix);
    if (idx >= 0) match = [idx, idx + prefix.length];
  }
  if (!match) return [];
  const firstLine = lineMap[match[0]];
  const lastLine = lineMap[Math.max(match[0], match[1] - 1)];
  const rects = [];
  for (let idx = firstLine; idx <= lastLine; idx++) {
    const ln = lines[idx];
    if (!ln) continue;
    // Vision origin is bottom-left; convert to CSS top-left coordinates.
    rects.push({
      left: ln.x * width,
      top: (1 - (ln.y + ln.h)) * height,
      width: ln.w * width,
      height: ln.h * height,
    });
  }
  return rects;
}

const TTS_HIGHLIGHT_COLOR = "rgba(233, 111, 26, 0.20)";
const TEXT_EXTENSIONS = new Set(["md", "markdown", "txt", "html", "htm"]);
const CHAPTER_RE = /^(?:第[零〇一二三四五六七八九十百千万两\d]+[章回卷部节篇](?:\s.*|[^\s]{0,35})|(?:chapter|part|book)\s+(?:\d+|[ivxlcdm]+)\b.*|序章|序言|前言|楔子|尾声|后记)$/iu;

// ── NSH WebView Bridge Helpers ───────────────────────────────────────────────
function postToHost(type, payload = {}) {
  const msg = JSON.stringify({ type, ...payload });
  try {
    if (window.nsh && typeof window.nsh.postMessage === "function") {
      window.nsh.postMessage(msg);
    } else if (window.webkit?.messageHandlers?.nsh?.postMessage) {
      window.webkit.messageHandlers.nsh.postMessage(msg);
    }
  } catch (err) {
    console.warn("SipBookEngine postToHost failed:", err);
  }
}

function setLoading(show, text = "正在打开书籍…") {
  const el = document.getElementById("sip-loading");
  const label = document.getElementById("sip-loading-text");
  if (label) label.textContent = text;
  if (el) el.hidden = !show;
}

function setError(message) {
  const el = document.getElementById("sip-error");
  if (!el) return;
  if (message) {
    el.textContent = String(message);
    el.hidden = false;
  } else {
    el.textContent = "";
    el.hidden = true;
  }
}

// ── Appearance & Font CSS Builder ────────────────────────────────────────────
const BUNDLED_FONT_FACES = `
@font-face {
  font-family: "LXGW WenKai";
  src: url("/fonts/wenkai.ttf") format("truetype");
  font-weight: 100 900;
  font-display: swap;
}
@font-face {
  font-family: "Noto Serif SC";
  src: url("/fonts/notoserif.otf") format("opentype");
  font-weight: 100 900;
  font-display: swap;
}
@font-face {
  font-family: "Noto Sans SC";
  src: url("/fonts/notosans.otf") format("opentype");
  font-weight: 100 900;
  font-display: swap;
}
@font-face {
  font-family: "Zhuque Fangsong";
  src: url("/fonts/zhuque.woff2") format("woff2");
  font-weight: 100 900;
  font-display: swap;
}
`;

function resolveTheme(themeId) {
  if (!themeId || themeId === "auto") {
    const dark = window.matchMedia?.("(prefers-color-scheme: dark)")?.matches;
    return dark
      ? { bg: "#141413", text: "#E6E4DF", ui: "#1E1D1B", border: "#2B2926", muted: "#94908A", dark: true }
      : { bg: "#FAF9F6", text: "#24231F", ui: "#F2EFE9", border: "#E3DFD7", muted: "#746F66", dark: false };
  }
  return READER_THEMES[themeId] || READER_THEMES.paper;
}

function resolveFontStack(fontFamily) {
  const f = String(fontFamily || "LXGW WenKai").trim();
  if (!f || f === "system" || f === "PingFang SC") {
    return '"PingFang SC", -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif';
  }
  if (f === "LXGW WenKai") return '"LXGW WenKai", "Noto Serif SC", "PingFang SC", serif';
  if (f === "Noto Serif SC") return '"Noto Serif SC", "Songti SC", serif';
  if (f === "Noto Sans SC") return '"Noto Sans SC", "PingFang SC", sans-serif';
  if (f === "Zhuque Fangsong") return '"Zhuque Fangsong", "FangSong", "Noto Serif SC", serif';
  return `"${f.replace(/"/g, "")}", "LXGW WenKai", "PingFang SC", serif`;
}

const LATIN_UNICODE_RANGE = "U+0020-007E, U+00A0-00FF, U+0100-024F, U+1E00-1EFF";

function buildSectionCss(appearance) {
  const theme = resolveTheme(appearance.theme);
  const stack = resolveFontStack(appearance.fontFamily);
  const baseSize = Math.max(12, Math.min(42, Number(appearance.fontSize) || 18));
  const enOffset = Math.max(-3, Math.min(3, Math.round(Number(appearance.englishFontSizeOffset) || 0)));
  const rawEn = String(appearance.englishFontFamily || "").trim();
  const safeEn = rawEn.replace(/"/g, "");
  const isLatinBook = Boolean(appearance.isLatinBook);
  const enRatioPct = Math.round(((baseSize + enOffset) / baseSize) * 1000) / 10;

  let size = baseSize;
  let latinFaceCss = "";
  let finalStack = stack;

  if (safeEn && appearance.englishFontUrl) {
    latinFaceCss = `@font-face { font-family: "SipLatinCustom"; src: url("${appearance.englishFontUrl}"); unicode-range: ${LATIN_UNICODE_RANGE}; ${enOffset !== 0 ? `size-adjust: ${enRatioPct}%; ` : ""}font-display: swap; }\n`;
    finalStack = `"SipLatinCustom", ${stack}`;
  } else if (safeEn) {
    if (enOffset !== 0 && isLatinBook) {
      size = Math.max(12, Math.min(42, baseSize + enOffset));
      finalStack = `"${safeEn}", ${stack}`;
    } else if (enOffset !== 0) {
      latinFaceCss = `@font-face { font-family: "SipLatinScaled"; src: local("${safeEn}"); unicode-range: ${LATIN_UNICODE_RANGE}; size-adjust: ${enRatioPct}%; }\n`;
      finalStack = `"SipLatinScaled", "${safeEn}", ${stack}`;
    } else {
      finalStack = `"${safeEn}", ${stack}`;
    }
  } else if (enOffset !== 0 && isLatinBook) {
    size = Math.max(12, Math.min(42, baseSize + enOffset));
  }

  const lh = Math.max(1.2, Math.min(2.6, Number(appearance.lineHeight) || 1.85));
  const align = ["left", "justify", "center", "right"].includes(appearance.textAlign)
    ? appearance.textAlign
    : "left";
  const customFace = appearance.customFontUrl && appearance.customFontName
    ? `@font-face { font-family: "${String(appearance.customFontName).replace(/"/g, "")}"; src: url("${appearance.customFontUrl}"); font-display: swap; }\n`
    : "";
  const spacerCss = appearance.compactEpubSpacers
    ? "p[data-qbr-epub-spacer]{max-height:0.45em!important;margin:0!important;}\n"
    : "";
  const einkCss = appearance.eink
    ? "*{transition:none!important;animation:none!important;} html,body{background:#ffffff!important;color:#000000!important;}\n"
    : "";
  const imgCss = appearance.showImages === false ? "img,svg,picture{display:none!important;}\n" : "";

  return `${BUNDLED_FONT_FACES}${customFace}${latinFaceCss}
html {
  --theme-bg-color: ${theme.bg};
  background: ${theme.bg} !important;
  color: ${theme.text} !important;
}
body {
  background: ${theme.bg} !important;
  color: ${theme.text} !important;
  padding-bottom: 24px;
}
body, body p, body li, body blockquote, body dd, body dt {
  font-family: ${finalStack} !important;
  font-size: ${size}px !important;
  line-height: ${lh} !important;
  text-align: ${align} !important;
  font-kerning: normal;
  font-feature-settings: "palt" 1;
  line-break: strict;
}
body.sip-tts-spotlight p,
body.sip-tts-spotlight li,
body.sip-tts-spotlight blockquote,
body.sip-tts-spotlight h1,
body.sip-tts-spotlight h2,
body.sip-tts-spotlight h3,
body.sip-tts-spotlight h4,
body.sip-tts-spotlight dd,
body.sip-tts-spotlight dt {
  opacity: 0.28;
  transition: opacity 0.25s ease;
}
body.sip-tts-spotlight .sip-tts-host,
body.sip-tts-spotlight .sip-tts-host * {
  opacity: 1 !important;
}
blockquote {
  border-left: none !important;
  background: ${theme.dark ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.035)"} !important;
  border-radius: 10px !important;
  padding: 12px 16px !important;
  margin: 14px 0 !important;
}
a[href] {
  color: ${appearance.eink ? "#000000" : theme.dark ? "#FFA45C" : "#AF490C"} !important;
  text-decoration: underline;
  text-underline-offset: 0.16em;
}
::selection {
  background: rgba(233, 111, 26, 0.22);
}
.-epub-media-overlay-active,
.media-overlay-active,
.sip-smil-active {
  background: rgba(233, 111, 26, 0.20) !important;
  border-radius: 4px !important;
  box-shadow: 0 0 0 2px rgba(233, 111, 26, 0.14) !important;
}
img {
  max-width: 100%;
  height: auto;
}
${spacerCss}${einkCss}${imgCss}`;
}

function applyRootTheme(appearance) {
  const theme = resolveTheme(appearance.theme);
  const root = document.documentElement;
  root.style.setProperty("--sip-accent", appearance.eink ? "#000000" : theme.dark ? "#FFA45C" : "#E96F1A");
  root.style.setProperty("--sip-bg", appearance.eink ? "#ffffff" : theme.bg);
  root.style.setProperty("--sip-text", appearance.eink ? "#000000" : theme.text);
  root.style.setProperty("--sip-ui", theme.ui || theme.bg);
  root.style.setProperty("--sip-border", theme.border || "#dcd5c8");
  root.style.setProperty("--sip-muted", theme.muted || "#746f66");
}

// ── Text-Book Converter (Markdown / TXT / HTML -> Foliate Book Interface) ───
function decodeBookText(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let encoding = "utf-8";
  if (data[0] === 0xff && data[1] === 0xfe) encoding = "utf-16le";
  else if (data[0] === 0xfe && data[1] === 0xff) encoding = "utf-16be";
  let text;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(data);
  } catch {
    if (encoding !== "utf-8") throw new Error("文本编码不支持");
    try {
      text = new TextDecoder("gb18030", { fatal: true }).decode(data);
    } catch {
      text = new TextDecoder("utf-8", { fatal: false }).decode(data);
    }
  }
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

// ---------- 本地文本章节 ----------
// 只保留书内正文。标题和样式由阅读器重新生成。
function parseBookHtml(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const el of doc.querySelectorAll("script,style,link,meta,base,iframe,frame,object,embed,form,noscript")) {
    el.remove();
  }
  return doc;
}

function makeTextBook(bytes, fileName) {
  const text = decodeBookText(bytes);
  const ext = String(fileName || "").split(".").pop().toLowerCase();
  const baseTitle = String(fileName || "Book").replace(/\.[^.]+$/, "");
  const sections = [];
  const toc = [];
  const urls = [];

  const wrapHtml = (title, bodyHtml) => `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob: http: https:; style-src 'unsafe-inline' blob:; font-src data: blob: http: https:; base-uri 'none'; form-action 'none'">
<title>${escapeHtml(title)}</title>
<style>body{margin:0;padding:1.2em;overflow-wrap:anywhere;}p{margin:0 0 0.85em;}h1,h2,h3,h4{line-height:1.35;margin:1.1em 0 0.55em;}pre{padding:12px;border-radius:8px;overflow-x:auto;background:rgba(128,128,128,0.08);font-size:0.86em;}code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}table{border-collapse:collapse;width:100%;font-size:0.88em;margin:1em 0;}th,td{border:1px solid rgba(128,128,128,0.28);padding:6px 8px;}</style>
</head><body>${bodyHtml}</body></html>`;

  if (ext === "txt") {
    const lines = text.split("\n");
    let currentTitle = baseTitle;
    let currentLines = [];
    const flush = () => {
      if (!currentLines.length) return;
      const idx = sections.length;
      const body = currentLines
        .join("\n")
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br/>")}</p>`)
        .join("\n");
      const html = wrapHtml(currentTitle, `<h2>${escapeHtml(currentTitle)}</h2>\n${body}`);
      sections.push({ title: currentTitle, html });
      toc.push({ label: currentTitle, href: `section-${idx}.xhtml`, subitems: [] });
      currentLines = [];
    };
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.length <= 48 && CHAPTER_RE.test(trimmed)) {
        if (currentLines.some((l) => l.trim())) flush();
        currentTitle = trimmed;
      } else {
        currentLines.push(line);
      }
    }
    flush();
    if (!sections.length) {
      sections.push({ title: baseTitle, html: wrapHtml(baseTitle, `<p>${escapeHtml(text)}</p>`) });
      toc.push({ label: baseTitle, href: "section-0.xhtml", subitems: [] });
    }
  } else if (ext === "html" || ext === "htm") {
    const parsed = parseBookHtml(text);
    const headings = Array.from(parsed.querySelectorAll("h1,h2,h3"));
    headings.forEach((h, i) => {
      if (!h.id) h.id = `sip-h-${i}`;
      toc.push({ label: h.textContent?.trim() || `第 ${i + 1} 节`, href: `section-0.xhtml#${h.id}`, subitems: [] });
    });
    sections.push({ title: parsed.title || baseTitle, html: wrapHtml(parsed.title || baseTitle, parsed.body?.innerHTML || "") });
    if (!toc.length) toc.push({ label: parsed.title || baseTitle, href: "section-0.xhtml", subitems: [] });
  } else {
    // Markdown (GFM)
    const stripped = text.replace(/^---\n[\s\S]*?\n(?:---|\.\.\.)\s*(?:\n|$)/, "");
    const parser = new Marked({ gfm: true, breaks: false });
    const rawHtml = parser.parse(stripped, { async: false });
    const parsed = parseBookHtml(rawHtml);
    // Render ```mermaid blocks offline via obsidianmd/pele
    for (const codeEl of Array.from(parsed.querySelectorAll("pre > code.language-mermaid"))) {
      const pre = codeEl.parentElement;
      const src = (codeEl.textContent || "").trim();
      if (!pre || !src) continue;
      try {
        const res = renderPeleMermaid(src);
        if (res && typeof res.svg === "string" && res.svg.includes("<svg")) {
          const holder = parsed.createElement("div");
          holder.setAttribute("class", "sip-mermaid-block");
          holder.setAttribute("style", "margin:18px 0;padding:12px;border-radius:10px;overflow-x:auto;display:flex;justify-content:center;");
          holder.innerHTML = res.svg;
          pre.replaceWith(holder);
        }
      } catch {
        // keep original code block on invalid Mermaid syntax
      }
    }
    const headings = Array.from(parsed.querySelectorAll("h1,h2,h3"));
    headings.forEach((h, i) => {
      if (!h.id) h.id = `sip-h-${i}`;
      toc.push({ label: h.textContent?.trim() || `第 ${i + 1} 节`, href: `section-0.xhtml#${h.id}`, subitems: [] });
    });
    sections.push({ title: baseTitle, html: wrapHtml(baseTitle, parsed.body?.innerHTML || "") });
    if (!toc.length) toc.push({ label: baseTitle, href: "section-0.xhtml", subitems: [] });
  }

  const foliateSections = sections.map((sec, idx) => ({
    id: `section-${idx}`,
    href: `section-${idx}.xhtml`,
    size: sec.html.length,
    linear: "yes",
    load: () => {
      // .xhtml 仅作旧目录的定位键。正文和检索必须使用同一个 HTML 解析器。
      const blob = new Blob([sec.html], { type: "text/html;charset=utf-8" });
      const u = URL.createObjectURL(blob);
      urls.push(u);
      return u;
    },
    createDocument: () => new DOMParser().parseFromString(sec.html, "text/html"),
  }));

  return {
    metadata: { title: baseTitle, author: "" },
    toc,
    sections: foliateSections,
    resolveHref(href) {
      const [file, frag] = String(href || "").split("#");
      const idx = foliateSections.findIndex((s) => s.href === file);
      if (idx < 0) return null;
      return {
        index: idx,
        anchor: (doc) => (frag ? doc.getElementById(frag) : doc.body),
      };
    },
    splitTOCHref(href) {
      const [file, frag] = String(href || "").split("#");
      return [file, frag];
    },
    getTOCFragment(doc, id) {
      return id ? doc.getElementById(id) : doc.body;
    },
    isExternal(uri) {
      return /^(?:https?:|mailto:)/i.test(String(uri || ""));
    },
    destroy() {
      for (const u of urls) URL.revokeObjectURL(u);
      urls.length = 0;
    },
  };
}

// ── Streaming Virtual Book Adapter for Legado 3.0 Serialized Books ───────────
function makeLegadoStreamBook(manifest, manifestUrl) {
  const parsedUrl = new URL(manifestUrl);
  const origin = parsedUrl.origin;
  const token = parsedUrl.searchParams.get("token") || "";
  const bookId = String(manifest.bookId || "");
  const chapters = Array.isArray(manifest.chapters) ? manifest.chapters : [];
  const urls = new Map();
  const htmlCache = new Map();

  const fetchChapterHtml = async (idx) => {
    if (htmlCache.has(idx)) return htmlCache.get(idx);
    const chUrl = `${origin}/legado-chapter/${encodeURIComponent(bookId)}/${idx}?token=${encodeURIComponent(token)}`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15000);
    let resp;
    try {
      resp = await fetch(chUrl, { cache: "no-store", signal: ac.signal });
    } catch (err) {
      if (err?.name === "AbortError") throw new Error("章节加载超时，请尝试切换书源");
      throw err;
    } finally {
      clearTimeout(timer);
    }
    if (!resp.ok) throw new Error(`章节加载失败 (HTTP ${resp.status})`);
    const raw = await resp.text();
    const cleaned = raw.replace(/^\s*<\?xml[^>]*\?>\s*/i, "");
    const html = cleaned.includes("Content-Security-Policy")
      ? cleaned
      : cleaned.replace("<head>", '<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data: blob: http: https:; style-src \'unsafe-inline\' blob:; font-src data: blob: http: https:; base-uri \'none\'; form-action \'none\'"/>');
    htmlCache.set(idx, html);
    return html;
  };

  const foliateSections = chapters.map((ch) => {
    const idx = Number(ch.idx ?? 0);
    return {
      id: `ch-${idx}.xhtml`,
      href: `ch-${idx}.xhtml`,
      size: 4096,
      linear: "yes",
      load: async () => {
        const html = await fetchChapterHtml(idx);
        const blob = new Blob([html], { type: "text/html;charset=utf-8" });
        const u = URL.createObjectURL(blob);
        urls.set(idx, u);
        return u;
      },
      unload: () => {
        const u = urls.get(idx);
        if (u) {
          URL.revokeObjectURL(u);
          urls.delete(idx);
        }
      },
      createDocument: async () => {
        const html = await fetchChapterHtml(idx);
        return new DOMParser().parseFromString(html, "text/html");
      },
    };
  });

  const toc = chapters.map((ch) => ({
    label: String(ch.title || `第 ${Number(ch.idx ?? 0) + 1} 章`),
    href: `ch-${Number(ch.idx ?? 0)}.xhtml`,
    subitems: [],
  }));

  return {
    metadata: {
      title: String(manifest.title || "网络书源书籍"),
      author: String(manifest.author || ""),
      language: "zh-CN",
    },
    toc,
    sections: foliateSections,
    invalidateChapter(idx) {
      htmlCache.delete(idx);
      const u = urls.get(idx);
      if (u) {
        URL.revokeObjectURL(u);
        urls.delete(idx);
      }
    },
    resolveHref(href) {
      const [file, frag] = String(href || "").split("#");
      const idx = foliateSections.findIndex((s) => s.href === file);
      if (idx < 0) return null;
      return {
        index: idx,
        anchor: (doc) => (frag ? doc.getElementById(frag) : doc.body),
      };
    },
    splitTOCHref(href) {
      const [file, frag] = String(href || "").split("#");
      return [file, frag];
    },
    getTOCFragment(doc, id) {
      return id ? doc.getElementById(id) : doc.body;
    },
    isExternal(uri) {
      return /^(?:https?:|mailto:)/i.test(String(uri || ""));
    },
    destroy() {
      for (const u of urls.values()) URL.revokeObjectURL(u);
      urls.clear();
      htmlCache.clear();
    },
  };
}

// ── Flatten Foliate/PDF TOC into serializable tree ───────────────────────────
function serializeToc(items, depth = 0) {
  if (!Array.isArray(items) || depth > 6) return [];
  return items
    .filter((item) => item && (item.label || item.href))
    .map((item) => ({
      label: String(item.label || "").trim() || "未命名章节",
      href: String(item.href || ""),
      subitems: serializeToc(item.subitems || item.children || [], depth + 1),
    }));
}

// ── Sentence Splitter for TTS ────────────────────────────────────────────────
function splitSentences(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const raw = clean.split(/(?<=[。！？.!?；;])\s*/u).filter((s) => s.trim().length > 0);
  const out = [];
  let buf = "";
  for (const part of raw) {
    if ((buf + " " + part).trim().length < 180) {
      buf = (buf ? buf + " " : "") + part;
    } else {
      if (buf) out.push(buf.trim());
      buf = part;
    }
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

// ── Main Engine Controller ───────────────────────────────────────────────────
class SipBookController {
  constructor() {
    this.mode = null; // "foliate" | "pdf"
    this.bookId = null;
    this.fileName = "";
    this.appearance = {
      theme: "paper",
      fontFamily: "LXGW WenKai",
      fontSize: 18,
      lineHeight: 1.85,
      textAlign: "left",
      columns: "1",
      readMode: "paginated",
      compactEpubSpacers: true,
      eink: false,
      showImages: true,
    };
    this.highlights = [];
    this.vocabWords = [];
    this.bilingualEnabled = false;
    this.lastDblClickAt = 0;
    this.foliateView = null;
    this.foliateTextBook = null;
    this.foliateResizeObserver = null;
    this.foliateSearchHits = [];
    this.activeSelection = null;

    // PDF state
    this.pdfDoc = null;
    this.pdfPage = 1;
    this.pdfTotalPages = 0;
    this.pdfZoom = 1.0;
    this.pdfPageMeta = [];
    this.pdfRenderedPages = new Set();
    this.pdfTextCache = new Map();
    this.pdfTextContentCache = new Map();
    this.pdfAnnotationsCache = new Map();
    this.pdfOcrCache = new Map();
    this.pdfCanvasCache = new Map();
    this.pdfActiveTasks = new Map();
    this.pdfRenderEpoch = 0;
    this.pdfLayoutMode = "";
    this.pdfReturnStack = [];
    this.pdfHoverTimer = null;
    this.pdfHoverPreviewEl = null;
    this.pdfReturnPillEl = null;
    this.pdfObserver = null;
    this.pdfSearchHits = [];
    this.pdfToc = [];
    this.pdfXrefIndex = new PdfXrefIndex();
    this.pdfSmartCandidates = [];
    this.pdfMarkup = new PdfMarkupController(this, postToHost);
    this.pdfFourView = new PdfFourViewController(this, postToHost);
    this.ttsOverlayId = null;
    this.activeTtsCfi = null;
    this.activeTtsDoc = null;
    this.activeTtsRange = null;
    this.activeTtsSentence = "";
    this.activeTtsPage = 0;
    this.ttsTurnedForSentence = false;
    this.ttsNavigating = false;
    this.foliateNoteBadges = new Map();
    this.boundaryArmedDir = 0;
    this.boundaryArmTimer = null;
    this.mediaOverlayAvailable = false;
    this.mediaOverlayPlaying = false;
    this.mediaOverlayRate = 1.0;
  }

  destroyCurrent() {
    this.activeSelection = null;
    this.foliateSearchHits = [];
    this.pdfSearchHits = [];
    this.mediaOverlayAvailable = false;
    this.mediaOverlayPlaying = false;
    try {
      this.foliateView?.mediaOverlay?.stop?.();
    } catch {}
    if (this.foliateResizeObserver) {
      this.foliateResizeObserver.disconnect();
      this.foliateResizeObserver = null;
    }
    if (this.foliateView) {
      const book = this.foliateView.book;
      try { this.foliateView.close(); } catch {}
      try { book?.destroy?.(); } catch {}
      try { this.foliateView.remove(); } catch {}
      this.foliateView = null;
    }
    if (this.foliateTextBook) {
      try { this.foliateTextBook.destroy(); } catch {}
      this.foliateTextBook = null;
    }
    if (this.pdfObserver) {
      this.pdfObserver.disconnect();
      this.pdfObserver = null;
    }
    this.cancelAllPdfRenderTasks();
    this.clearPdfCanvasCache();
    this.hidePdfLinkPreview();
    this.pdfReturnPillEl?.remove();
    this.pdfReturnPillEl = null;
    this.pdfReturnStack = [];
    this.pdfXrefIndex?.reset();
    this.pdfSmartCandidates = [];
    this.pdfMarkup?.reset();
    this.pdfFourView?.reset();
    document.getElementById("sip-pdf-lightbox")?.remove();
    if (this.pdfDoc) {
      try { this.pdfDoc.destroy(); } catch {}
      this.pdfDoc = null;
    }
    this.pdfRenderedPages.clear();
    this.pdfTextCache.clear();
    this.pdfTextContentCache.clear();
    this.pdfAnnotationsCache.clear();
    this.pdfOcrCache.clear();
    this.pdfPageMeta = [];
    this.pdfLayoutMode = "";
    this.paintedFoliateCfis = new Set();
    this.foliateNoteBadges.clear();
    this.activeTtsDoc = null;
    this.activeTtsRange = null;
    hideNoteTooltip();
    document.getElementById("sip-lightbox")?.remove();
    const fHost = document.getElementById("sip-foliate-host");
    const pHost = document.getElementById("sip-pdf-host");
    if (fHost) { fHost.replaceChildren(); fHost.hidden = true; }
    if (pHost) { pHost.replaceChildren(); pHost.hidden = true; }
    this.mode = null;
  }

  async openBook(cmd) {
    this.destroyCurrent();
    setError("");
    setLoading(true, "正在加载书籍…");
    this.bookId = cmd.bookId;
    this.fileName = cmd.fileName || "book.epub";
    if (cmd.appearance) this.appearance = { ...this.appearance, ...cmd.appearance };
    this.highlights = Array.isArray(cmd.highlights) ? cmd.highlights : [];
    applyRootTheme(this.appearance);

    try {
      const ext = String(cmd.format || this.fileName.split(".").pop() || "").toLowerCase();
      this.bookFormat = ext;
      const resp = await fetch(cmd.url);
      if (!resp.ok) throw new Error(`书籍读取失败 (HTTP ${resp.status})`);
      if (ext === "legado") {
        const manifest = await resp.json();
        this.legadoManifestUrl = cmd.url;
        this.legadoManifest = manifest;
        await this.openFoliate(null, "legado", cmd);
      } else {
        const buf = await resp.arrayBuffer();
        const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(16, buf.byteLength)));
        const isPdf = ext === "pdf" || head.startsWith("%PDF-");
        if (isPdf) {
          await this.openPdf(buf, cmd);
        } else {
          await this.openFoliate(buf, ext, cmd);
        }
      }
      setLoading(false);
    } catch (err) {
      setLoading(false);
      const msg = err?.message || String(err);
      setError(`无法打开书籍：${msg}`);
      postToHost("error", { code: "open-failed", message: msg });
    }
  }

  // ── Foliate Engine (EPUB / MOBI / AZW3 / FB2 / CBZ / MD / TXT / HTML) ────
  async openFoliate(arrayBuffer, ext, cmd) {
    this.mode = "foliate";
    const host = document.getElementById("sip-foliate-host");
    host.hidden = false;

    const view = document.createElement("foliate-view");
    this.foliateView = view;
    host.replaceChildren(view);

    view.addEventListener("relocate", (e) => {
      if (this.foliateView !== view) return;
      const d = e.detail || {};
      const reason = this.ttsNavigating ? "tts-follow" : (d.reason || "");
      postToHost("relocate", {
        cfi: d.cfi || "",
        fraction: Number.isFinite(d.fraction) ? d.fraction : 0,
        page: d.location?.current ? d.location.current + 1 : (d.pageItem?.label ? Number(d.pageItem.label) || 1 : 1),
        totalPages: d.location?.total || 0,
        chapterTitle: d.tocItem?.label || "",
        chapterIndex: Number.isInteger(d.index) ? d.index : 0,
        reason,
      });
    });

    view.addEventListener("load", (e) => {
      if (this.foliateView !== view) return;
      const { doc, index } = e.detail || {};
      if (!doc) return;
      if (ext === "epub" && !view.isFixedLayout) markEpubSpacerParagraphs(doc);
      this.injectSectionStyle(doc);
      this.bindSectionEvents(doc, index);
      if (this.vocabWords.length > 0) this.paintVocabMarks(doc, index);
      if (this.bilingualEnabled) this.requestBilingualForDoc(doc, index);
    });

    view.addEventListener("create-overlay", (e) => {
      if (this.foliateView !== view) return;
      const index = e.detail?.index;
      this.repaintFoliateHighlights(index);
    });

    view.addEventListener("draw-annotation", (e) => {
      const { draw, annotation, doc } = e.detail || {};
      if (!draw || !annotation) return;
      if (annotation.isTts) {
        draw((rects, opts) => {
          const shape = Overlayer.highlight(rects, opts);
          shape.style.removeProperty("opacity");
          return shape;
        }, { color: TTS_HIGHLIGHT_COLOR });
        return;
      }
      const colorId = annotation.colorId || "amber";
      const style = annotation.style || "marker";
      const stroke = HIGHLIGHT_STROKES[colorId] || HIGHLIGHT_STROKES.amber;
      const noteText = String(annotation.note || "").trim();
      const secKey = annotation.value || annotation.id || "";
      if (HIGHLIGHT_FILLS[colorId]) {
        draw((rects, opts) => {
          const svgNS = "http://www.w3.org/2000/svg";
          let shape;
          if (style === "underline") {
            shape = document.createElementNS(svgNS, "g");
            for (const r of rects) {
              if (r.width < 1 || r.height < 1) continue;
              const line = document.createElementNS(svgNS, "line");
              line.setAttribute("x1", String(r.left));
              line.setAttribute("x2", String(r.right));
              line.setAttribute("y1", String(r.bottom));
              line.setAttribute("y2", String(r.bottom));
              line.setAttribute("stroke", stroke);
              line.setAttribute("stroke-width", "2");
              line.setAttribute("stroke-linecap", "round");
              shape.appendChild(line);
            }
          } else if (style === "wavy") {
            shape = document.createElementNS(svgNS, "g");
            for (const r of rects) {
              if (r.width < 2 || r.height < 1) continue;
              const path = document.createElementNS(svgNS, "path");
              let d = `M ${r.left} ${r.bottom + 1.5}`;
              const step = 6;
              let x = r.left;
              let up = true;
              while (x + step <= r.right + 1) {
                const mid = x + step / 2;
                const end = Math.min(x + step, r.right);
                d += ` Q ${mid} ${r.bottom + (up ? -1.4 : 4.2)} ${end} ${r.bottom + 1.5}`;
                x += step;
                up = !up;
              }
              path.setAttribute("d", d);
              path.setAttribute("fill", "none");
              path.setAttribute("stroke", stroke);
              path.setAttribute("stroke-width", "1.7");
              path.setAttribute("stroke-linecap", "round");
              shape.appendChild(path);
            }
          } else {
            shape = Overlayer.highlight(rects, opts);
            shape.style.removeProperty("opacity");
          }
          if (noteText && rects.length) {
            const last = rects[rects.length - 1];
            const cx = last.right + 9;
            const cy = last.top + Math.min(last.height * 0.4, 9);
            const badge = document.createElementNS(svgNS, "g");
            const circle = document.createElementNS(svgNS, "circle");
            circle.setAttribute("cx", String(cx));
            circle.setAttribute("cy", String(cy));
            circle.setAttribute("r", "7");
            circle.setAttribute("fill", stroke);
            circle.setAttribute("opacity", "0.92");
            const dot = document.createElementNS(svgNS, "circle");
            dot.setAttribute("cx", String(cx));
            dot.setAttribute("cy", String(cy));
            dot.setAttribute("r", "2.1");
            dot.setAttribute("fill", "#FFFFFF");
            badge.appendChild(circle);
            badge.appendChild(dot);
            shape.appendChild(badge);
            if (doc) {
              if (!this.foliateNoteBadges.has(doc)) this.foliateNoteBadges.set(doc, new Map());
              this.foliateNoteBadges.get(doc).set(secKey, {
                left: cx - 9, top: cy - 9, right: cx + 9, bottom: cy + 9,
                width: 18, height: 18, note: noteText,
              });
            }
          } else if (doc && this.foliateNoteBadges.has(doc)) {
            this.foliateNoteBadges.get(doc).delete(secKey);
          }
          return shape;
        }, { color: HIGHLIGHT_FILLS[colorId] });
      } else {
        draw(Overlayer.outline, { color: "#E96F1A" });
      }
    });

    view.addEventListener("show-annotation", (e) => {
      const { value, range } = e.detail || {};
      const hit = this.highlights.find((h) => h.locationCfi === value);
      if (hit) {
        const rect = this.rangeToHostRect(range);
        postToHost("highlightClick", { id: hit.id, rect });
      }
    });

    let target;
    if (ext === "legado") {
      this.foliateTextBook = makeLegadoStreamBook(this.legadoManifest, this.legadoManifestUrl);
      target = this.foliateTextBook;
    } else if (TEXT_EXTENSIONS.has(ext)) {
      this.foliateTextBook = makeTextBook(arrayBuffer, this.fileName);
      target = this.foliateTextBook;
    } else {
      target = new File([arrayBuffer], this.fileName);
    }

    await view.open(target);
    this.applyFoliateLayout();
    view.renderer?.setStyles?.(buildSectionCss(this.appearance));

    // EPUB3 Media Overlays (SMIL) read-along support
    this.mediaOverlayAvailable = Boolean(view.mediaOverlay);
    this.mediaOverlayPlaying = false;
    if (view.mediaOverlay) {
      const activeCls = view.book?.media?.activeClass || "-epub-media-overlay-active";
      if (activeCls && activeCls !== "-epub-media-overlay-active") {
        view.renderer?.setStyles?.(
          `${buildSectionCss(this.appearance)}\n.${activeCls.replace(/[^a-zA-Z0-9_-]/g, "")}{background:rgba(233,111,26,0.20)!important;border-radius:4px!important;}`
        );
      }
      view.mediaOverlay.addEventListener("highlight", (ev) => {
        this.mediaOverlayPlaying = true;
        postToHost("mediaOverlayState", {
          available: true,
          playing: true,
          rate: this.mediaOverlayRate,
          textRef: ev?.detail?.text || "",
        });
      });
      view.mediaOverlay.addEventListener("error", (ev) => {
        this.mediaOverlayPlaying = false;
        postToHost("mediaOverlayState", {
          available: true,
          playing: false,
          rate: this.mediaOverlayRate,
          error: ev?.detail?.message || String(ev?.detail || "视听同步播放失败"),
        });
      });
    }
    postToHost("mediaOverlayReady", {
      available: this.mediaOverlayAvailable,
      duration: view.book?.media?.duration || "",
    });

    this.foliateResizeObserver = new ResizeObserver(() => {
      if (this.foliateView === view) this.applyFoliateLayout();
    });
    this.foliateResizeObserver.observe(host);

    // Restore saved position gracefully
    const initOpts = {};
    if (cmd.initialCfi) initOpts.lastLocation = cmd.initialCfi;
    else if (typeof cmd.initialFraction === "number" && cmd.initialFraction > 0) {
      initOpts.lastLocation = { fraction: Math.max(0, Math.min(1, cmd.initialFraction)) };
    } else {
      initOpts.showTextStart = true;
    }
    try {
      await view.init(initOpts);
    } catch {
      try { await view.goToTextStart(); } catch { await view.goTo(0); }
    }

    // Extract metadata, TOC, and optional cover
    const meta = view.book?.metadata || {};
    const title = typeof meta.title === "string"
      ? meta.title
      : (meta.title?.["zh-CN"] || meta.title?.zh || meta.title?.en || Object.values(meta.title || {})[0] || "");
    const authorRaw = meta.author;
    const author = Array.isArray(authorRaw)
      ? authorRaw.map((a) => (typeof a === "string" ? a : a?.name || "")).filter(Boolean).join(", ")
      : (typeof authorRaw === "string" ? authorRaw : authorRaw?.name || "");

    let coverDataUrl = "";
    try {
      const coverBlob = await view.book?.getCover?.();
      if (coverBlob) {
        coverDataUrl = await new Promise((resolve) => {
          const r = new FileReader();
          r.onload = () => resolve(typeof r.result === "string" ? r.result : "");
          r.onerror = () => resolve("");
          r.readAsDataURL(coverBlob);
        });
      }
    } catch {}

    this.repaintFoliateHighlights();

    postToHost("bookLoaded", {
      bookId: this.bookId,
      isPdf: false,
      isFixedLayout: Boolean(view.isFixedLayout),
      metadata: {
        title: String(title || "").trim(),
        author: String(author || "").trim(),
        language: String(meta.language || ""),
      },
      toc: serializeToc(view.book?.toc || []),
      pageCount: view.book?.sections?.length || 0,
      coverDataUrl,
    });
  }

  applyFoliateLayout() {
    const view = this.foliateView;
    const host = document.getElementById("sip-foliate-host");
    if (!view?.renderer || !host) return;
    const width = host.clientWidth || window.innerWidth || 900;
    const cols = this.appearance.columns === "2" && width > 740 ? 2 : 1;
    const flow = this.appearance.readMode === "scroll" ? "scrolled" : "paginated";
    const maxInline = Math.max(320, Math.min(760, Math.floor((width - 48) / cols)));
    try {
      // 分页器对重复写入同一属性也会重新排版。
      const renderer = view.renderer;
      for (const [name, value] of [
        ["flow", flow], ["max-column-count", String(cols)],
        ["max-inline-size", `${maxInline}px`], ["gap", cols === 2 ? "6%" : "4%"],
      ]) {
        if (renderer.getAttribute(name) !== value) renderer.setAttribute(name, value);
      }
    } catch {}
    // Subtle center spine line for double-page spread mode only
    let spine = host.querySelector(".sip-spread-spine");
    if (cols === 2 && flow === "paginated") {
      if (!spine) {
        spine = document.createElement("div");
        spine.className = "sip-spread-spine";
        host.appendChild(spine);
      }
    } else if (spine) {
      spine.remove();
    }
  }

  injectSectionStyle(doc) {
    if (!doc?.head) return;
    doc.querySelectorAll("style[data-sip-book]").forEach((s) => s.remove());
    const style = doc.createElement("style");
    style.setAttribute("data-sip-book", "1");
    style.textContent =
      buildSectionCss(this.appearance) +
      `\n.sip-vocab-mark { border-bottom: 1.5px dotted rgba(217, 119, 6, 0.72); border-radius: 2px; cursor: pointer; transition: background-color 120ms ease; }\n` +
      `.sip-vocab-mark:hover { background-color: rgba(217, 119, 6, 0.14); }\n` +
      `.sip-bilingual-zh { display: block; margin-top: 0.35em; margin-bottom: 0.85em; font-size: 0.88em; line-height: 1.72; opacity: 0.76; font-weight: 400; letter-spacing: 0.01em; border-left: none !important; }\n`;
    doc.head.appendChild(style);
  }

  rangeToHostRect(range) {
    if (!range) return { x: window.innerWidth / 2, y: 120, width: 0, height: 0 };
    try {
      const r = range.getBoundingClientRect();
      const win = range.startContainer?.ownerDocument?.defaultView;
      const frame = win?.frameElement;
      const fRect = frame ? frame.getBoundingClientRect() : { left: 0, top: 0 };
      return {
        x: Math.round(fRect.left + r.left),
        y: Math.round(fRect.top + r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    } catch {
      return { x: window.innerWidth / 2, y: 120, width: 0, height: 0 };
    }
  }

  bindSectionEvents(doc, index) {
    const emitSelection = () => {
      const sel = doc.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return;
      const text = sel.toString().replace(/\s+/g, " ").trim();
      if (!text) return;
      const range = sel.getRangeAt(0);
      let cfi = "";
      try {
        cfi = this.foliateView?.getCFI?.(index, range) || "";
      } catch {}
      const rect = this.rangeToHostRect(range);
      let sentence = text;
      try {
        const block = range.startContainer?.parentElement?.closest("p,li,blockquote,h1,h2,h3,h4,div") || range.startContainer?.parentElement;
        if (block) {
          const full = block.textContent || "";
          const pos = full.indexOf(text.slice(0, 24));
          if (pos >= 0) sentence = sentenceAround(full, pos, pos + text.length);
        }
      } catch {}
      const ctx = extractSelectionContext(range, text);
      this.activeSelection = { text, sentence, ...ctx, cfi, index, range: range.cloneRange() };
      const isDblClick =
        Date.now() - this.lastDblClickAt < 340 &&
        text.length <= 36 &&
        /[a-zA-Z]/.test(text) &&
        text.split(/\s+/).length <= 3;
      postToHost("selection", {
        text,
        sentence,
        contextBefore: ctx.contextBefore,
        contextAfter: ctx.contextAfter,
        cfi,
        page: index + 1,
        trigger: isDblClick ? "dblclick" : "drag",
        rect,
      });
    };

    doc.addEventListener("dblclick", () => {
      this.lastDblClickAt = Date.now();
    });

    doc.addEventListener("mouseup", () => {
      setTimeout(() => {
        const sel = doc.getSelection();
        if (!sel || sel.isCollapsed || !sel.toString().trim()) {
          if (this.activeSelection) {
            this.activeSelection = null;
            postToHost("selectionCleared");
          }
          return;
        }
        emitSelection();
      }, 15);
    });

    doc.addEventListener("click", (e) => {
      const vocabEl = e.target?.closest?.(".sip-vocab-mark");
      if (vocabEl) {
        e.preventDefault();
        e.stopPropagation();
        const word = vocabEl.getAttribute("data-vocab-word") || vocabEl.textContent?.trim() || "";
        if (!word) return;
        const range = doc.createRange();
        range.selectNodeContents(vocabEl);
        const rect = this.rangeToHostRect(range);
        const block = vocabEl.closest("p,li,blockquote,div,section,h1,h2,h3,h4") || doc.body;
        const full = (block?.textContent || word).replace(/\s+/g, " ").trim();
        const pos = full.toLowerCase().indexOf(word.toLowerCase());
        const sentence = pos >= 0 ? sentenceAround(full, pos, pos + word.length) : full.slice(0, 260);
        let cfi = "";
        try {
          if (this.foliateView?.getCFI) cfi = this.foliateView.getCFI(index, range) || "";
        } catch {}
        postToHost("vocabClick", { word, sentence, cfi, page: index + 1, rect });
        return;
      }
      const sel = doc.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim()) return;
      const imgEl = e.target?.closest?.("img");
      if (imgEl && (imgEl.currentSrc || imgEl.src)) {
        e.preventDefault();
        e.stopPropagation();
        openBookLightbox(imgEl.currentSrc || imgEl.src);
        return;
      }
      if (e.target?.closest?.("a,button,input")) return;
      const win = doc.defaultView;
      const frame = win?.frameElement;
      const fRect = frame ? frame.getBoundingClientRect() : { left: 0 };
      const x = fRect.left + e.clientX;
      const ratio = x / Math.max(1, window.innerWidth);
      if (ratio > 0.25 && ratio < 0.75) {
        postToHost("tapZone", { zone: "center" });
      }
    });

    doc.addEventListener("mousemove", (e) => {
      const map = this.foliateNoteBadges.get(doc);
      if (!map || !map.size) return;
      const win = doc.defaultView;
      const frame = win?.frameElement;
      const fRect = frame ? frame.getBoundingClientRect() : { left: 0, top: 0 };
      let hit = null;
      for (const b of map.values()) {
        if (e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom) {
          hit = b;
          break;
        }
      }
      if (hit) {
        showNoteTooltip({
          left: fRect.left + hit.left,
          top: fRect.top + hit.top,
          bottom: fRect.top + hit.bottom,
          width: hit.width,
          height: hit.height,
        }, hit.note);
      } else {
        hideNoteTooltip();
      }
    });

    doc.addEventListener("contextmenu", (e) => {
      const imgEl = e.target?.closest?.("img");
      if (imgEl && (imgEl.currentSrc || imgEl.src)) {
        e.preventDefault();
        openBookLightbox(imgEl.currentSrc || imgEl.src);
        return;
      }
      // Keep reader clean of browser Reload/Back/Inspect menu clutter
      e.preventDefault();
    });

    doc.addEventListener("wheel", (e) => {
      if (this.appearance.readMode !== "scroll" || Math.abs(e.deltaY) < 18) return;
      const scroller = doc.scrollingElement || doc.documentElement;
      if (!scroller) return;
      const maxY = Math.max(0, scroller.scrollHeight - (doc.defaultView?.innerHeight || window.innerHeight));
      const atBottom = scroller.scrollTop >= maxY - 6;
      const atTop = scroller.scrollTop <= 6;
      if (!((atBottom && e.deltaY > 0) || (atTop && e.deltaY < 0))) return;
      const dir = e.deltaY > 0 ? 1 : -1;
      if (this.boundaryArmedDir === dir || Math.abs(e.deltaY) > 120) {
        this.boundaryArmedDir = 0;
        clearTimeout(this.boundaryArmTimer);
        void this.navigate({ action: dir > 0 ? "next" : "prev" });
        return;
      }
      this.boundaryArmedDir = dir;
      clearTimeout(this.boundaryArmTimer);
      this.boundaryArmTimer = setTimeout(() => { this.boundaryArmedDir = 0; }, 2500);
      showBoundaryHint(dir > 0 ? "已到本章末尾 · 再向下滚动进入下一章" : "已到本章开头 · 再向上滚动返回上一章");
    }, { passive: true });

    doc.addEventListener("keydown", (e) => {
      this.handleKeydown(e, doc);
    });
  }

  isRtlBook() {
    if (this.mode !== "foliate") return false;
    const dir = String(this.foliateView?.book?.dir || "").toLowerCase();
    return dir === "rtl";
  }

  handleKeydown(e, sourceDoc) {
    if (e.isComposing) return;
    const tgt = e.target;
    if (
      tgt &&
      (tgt.tagName === "INPUT" ||
        tgt.tagName === "TEXTAREA" ||
        tgt.tagName === "SELECT" ||
        tgt.isContentEditable)
    ) {
      return;
    }

    if ((e.metaKey || e.ctrlKey) && (e.key === "z" || e.key === "Z" || e.key === "y" || e.key === "Y")) {
      if (this.mode === "pdf" && this.pdfMarkup) {
        const isRedo = e.shiftKey || e.key === "y" || e.key === "Y";
        if (this.pdfMarkup.toolMode !== "select" || (isRedo ? this.pdfMarkup.redoStack.length : this.pdfMarkup.undoStack.length)) {
          const handled = isRedo ? this.pdfMarkup.redo() : this.pdfMarkup.undo();
          if (handled) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
        }
      }
      if (!e.shiftKey && (e.key === "z" || e.key === "Z")) {
        e.preventDefault();
        e.stopPropagation();
        postToHost("undoHighlight");
        return;
      }
    }

    if ((e.metaKey || e.ctrlKey) && this.mode === "pdf") {
      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        e.stopPropagation();
        void this.setPdfZoom(this.pdfZoom + 0.25);
      } else if (e.key === "-") {
        e.preventDefault();
        e.stopPropagation();
        void this.setPdfZoom(this.pdfZoom - 0.25);
      } else if (e.key === "0") {
        e.preventDefault();
        e.stopPropagation();
        void this.setPdfZoom(1.0);
      }
      return;
    }

    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const lowerKey = String(e.key || "").toLowerCase();
    // Single-key shortcuts while text is selected: T translate, D lookup, S save vocab, H highlight, A analyze, N note
    if (this.activeSelection && !e.shiftKey && ["t", "d", "s", "h", "a", "n"].includes(lowerKey)) {
      e.preventDefault();
      e.stopPropagation();
      postToHost("selectionShortcut", { key: lowerKey });
      return;
    }

    // Without active selection, pressing T toggles chapter bilingual mode (consistent with ArticleReader)
    if (!this.activeSelection && !e.shiftKey && lowerKey === "t" && this.mode !== "pdf") {
      e.preventDefault();
      e.stopPropagation();
      postToHost("keyCommand", { key: "t" });
      return;
    }

    const rtl = this.isRtlBook();
    let action = null;
    if (e.key === "ArrowRight") {
      action = rtl ? "prev" : "next";
    } else if (e.key === "ArrowLeft") {
      action = rtl ? "next" : "prev";
    } else if (e.key === "ArrowDown" || e.key === "PageDown") {
      action = "next";
    } else if (e.key === "ArrowUp" || e.key === "PageUp") {
      action = "prev";
    } else if (e.key === " " || e.code === "Space") {
      action = e.shiftKey ? "prev" : "next";
    } else if (!e.shiftKey && (e.key === "j" || e.key === "J")) {
      action = "next";
    } else if (!e.shiftKey && (e.key === "k" || e.key === "K")) {
      action = "prev";
    }

    if (action) {
      e.preventDefault();
      e.stopPropagation();
      void this.navigate({ action });
      return;
    }

    if (e.key === "Escape") {
      if (document.getElementById("sip-pdf-lightbox")) {
        document.getElementById("sip-pdf-lightbox")?.remove();
        e.preventDefault();
        return;
      }
      if (this.mode === "pdf" && this.pdfMarkup && this.pdfMarkup.toolMode !== "select") {
        this.pdfMarkup.setConfig({ toolMode: "select" });
        postToHost("pdfToolModeChanged", { mode: "select" });
        e.preventDefault();
        return;
      }
      (sourceDoc || document).getSelection?.()?.removeAllRanges?.();
      this.activeSelection = null;
      postToHost("selectionCleared");
      postToHost("keyCommand", { key: "Escape" });
    }
  }

  repaintFoliateHighlights(targetIndex) {
    const view = this.foliateView;
    if (!view) return;
    if (!this.paintedFoliateCfis) this.paintedFoliateCfis = new Set();
    const nextCfis = new Set();
    for (const h of this.highlights) {
      if (h.locationCfi) nextCfis.add(h.locationCfi);
    }
    for (const oldCfi of this.paintedFoliateCfis) {
      if (!nextCfis.has(oldCfi)) {
        try {
          view.deleteAnnotation?.({ value: oldCfi });
        } catch {}
      }
    }
    for (const h of this.highlights) {
      if (!h.locationCfi) continue;
      try {
        view.addAnnotation({
          value: h.locationCfi,
          colorId: h.colorId || "amber",
          style: h.style || "marker",
          note: h.note || "",
          id: h.id,
        });
      } catch {}
    }
    this.paintedFoliateCfis = nextCfis;
    void targetIndex;
  }

  // ── PDF Fixed-Layout Engine (Canvas + Official TextLayer + Zoom) ─────────
  async openPdf(arrayBuffer, cmd) {
    this.mode = "pdf";
    const host = document.getElementById("sip-pdf-host");
    host.hidden = false;
    host.replaceChildren();

    const loadingTask = getDocument({
      data: new Uint8Array(arrayBuffer),
      useSystemFonts: true,
      ...PDF_CMAP_OPTIONS,
    });
    const pdf = await loadingTask.promise;
    this.pdfDoc = pdf;
    this.pdfTotalPages = pdf.numPages;
    this.pdfZoom = Math.max(0.5, Math.min(3.0, Number(cmd.pdfZoom) || 1.0));
    this.pdfPage = Math.max(1, Math.min(pdf.numPages, Number(cmd.initialPage) || 1));

    // Read PDF metadata & outline TOC
    let metaTitle = "";
    let metaAuthor = "";
    try {
      const m = await pdf.getMetadata();
      metaTitle = String(m?.info?.Title || "").trim();
      metaAuthor = String(m?.info?.Author || "").trim();
    } catch {}

    this.pdfToc = await this.buildPdfOutline(pdf);

    // Inspect first page dimensions as default template
    const firstPage = await pdf.getPage(1);
    const firstVp = firstPage.getViewport({ scale: 1 });
    this.pdfPageMeta = Array.from({ length: pdf.numPages }, (_, i) => ({
      page: i + 1,
      width: firstVp.width,
      height: firstVp.height,
    }));

    // Render cover thumbnail from page 1 (skip near-blank white canvases)
    let coverDataUrl = "";
    try {
      const scale = Math.min(0.6, 360 / Math.max(1, firstVp.width));
      const cvp = firstPage.getViewport({ scale });
      const c = document.createElement("canvas");
      c.width = Math.ceil(cvp.width);
      c.height = Math.ceil(cvp.height);
      const ctx = c.getContext("2d");
      await firstPage.render({ canvasContext: ctx, viewport: cvp }).promise;
      if (!isCanvasBlankWhite(ctx, c.width, c.height)) {
        coverDataUrl = c.toDataURL("image/jpeg", 0.82);
      }
      c.width = c.height = 0;
    } catch {}

    await this.renderPdfLayout();

    postToHost("bookLoaded", {
      bookId: this.bookId,
      isPdf: true,
      isFixedLayout: true,
      metadata: { title: metaTitle, author: metaAuthor, language: "" },
      toc: this.pdfToc,
      pageCount: pdf.numPages,
      coverDataUrl,
    });

    this.emitPdfRelocate("init");
  }

  async buildPdfOutline(pdf) {
    try {
      const outline = await pdf.getOutline();
      if (!outline?.length) {
        return Array.from({ length: Math.min(pdf.numPages, 200) }, (_, i) => ({
          label: `第 ${i + 1} 页`,
          href: `pdf-page:${i + 1}`,
          subitems: [],
        }));
      }
      const convert = async (items, depth = 0) => {
        if (!Array.isArray(items) || depth > 5) return [];
        const out = [];
        for (const item of items) {
          let pageNum = 1;
          try {
            const dest = typeof item.dest === "string" ? await pdf.getDestination(item.dest) : item.dest;
            if (Array.isArray(dest) && dest[0]) {
              const idx = typeof dest[0] === "number" ? dest[0] : await pdf.getPageIndex(dest[0]);
              if (Number.isInteger(idx)) pageNum = idx + 1;
            }
          } catch {}
          out.push({
            label: String(item.title || `第 ${pageNum} 页`).trim(),
            href: `pdf-page:${pageNum}`,
            subitems: await convert(item.items || [], depth + 1),
          });
        }
        return out;
      };
      return await convert(outline);
    } catch {
      return [];
    }
  }

  computePdfFitWidth() {
    const host = document.getElementById("sip-pdf-host");
    const availW = Math.max(320, (host?.clientWidth || window.innerWidth || 900) - 48);
    const cols = this.appearance.readMode !== "scroll" && this.appearance.columns === "2" && availW > 860 ? 2 : 1;
    const slotW = cols === 2 ? Math.floor((availW - 24) / 2) : Math.min(availW, 920);
    return { slotW, cols };
  }

  getPdfPageColors() {
    return buildPdfObjectColors(this.appearance.bg, this.appearance.text);
  }

  cancelAllPdfRenderTasks() {
    for (const entry of this.pdfActiveTasks.values()) {
      try { entry.task?.cancel?.(); } catch {}
    }
    this.pdfActiveTasks.clear();
  }

  clearPdfCanvasCache() {
    for (const entry of this.pdfCanvasCache.values()) {
      if (entry?.url && entry.url.startsWith("blob:")) {
        try { URL.revokeObjectURL(entry.url); } catch {}
      }
    }
    this.pdfCanvasCache.clear();
  }

  putPdfCanvasCache(key, entry) {
    if (this.pdfCanvasCache.has(key)) {
      this.pdfCanvasCache.delete(key);
    }
    this.pdfCanvasCache.set(key, entry);
    // Keep up to 24 rendered page densities (LRU) for instant zoom-back & scroll-back
    while (this.pdfCanvasCache.size > 24) {
      const oldestKey = this.pdfCanvasCache.keys().next().value;
      const oldest = this.pdfCanvasCache.get(oldestKey);
      this.pdfCanvasCache.delete(oldestKey);
      if (oldest?.url && oldest.url.startsWith("blob:")) {
        try { URL.revokeObjectURL(oldest.url); } catch {}
      }
    }
  }

  getCachedPdfTextContent(page, pageNum) {
    const existing = this.pdfTextContentCache.get(pageNum);
    if (existing) return existing;
    const promise = page.getTextContent().catch((err) => {
      this.pdfTextContentCache.delete(pageNum);
      throw err;
    });
    this.pdfTextContentCache.set(pageNum, promise);
    return promise;
  }

  getCachedPdfAnnotations(page, pageNum) {
    const existing = this.pdfAnnotationsCache.get(pageNum);
    if (existing) return existing;
    const promise = page.getAnnotations({ intent: "display" }).catch(() => {
      this.pdfAnnotationsCache.delete(pageNum);
      return [];
    });
    this.pdfAnnotationsCache.set(pageNum, promise);
    return promise;
  }

  async renderPdfLayout(opts = {}) {
    const host = document.getElementById("sip-pdf-host");
    if (!host || !this.pdfDoc) return;
    const { slotW, cols } = this.computePdfFitWidth();
    const isScroll = this.appearance.readMode === "scroll";
    const layoutKey = `${isScroll ? "scroll" : "paged"}:${cols}`;
    const pageColors = this.getPdfPageColors();
    const paperBg = pageColors?.background || "#ffffff";

    this.pdfRenderEpoch += 1;
    const epoch = this.pdfRenderEpoch;
    this.cancelAllPdfRenderTasks();
    this.hidePdfLinkPreview();

    const canReuse =
      opts.reuseShells === true &&
      isScroll &&
      this.pdfLayoutMode === layoutKey &&
      host.querySelectorAll(".sip-pdf-page-shell").length === this.pdfTotalPages;

    if (canReuse) {
      // Zero-flash in-place zoom / theme update: keep existing canvases visible until new frames land
      this.pdfRenderedPages.clear();
      const shells = host.querySelectorAll(".sip-pdf-page-shell");
      const visible = [];
      const hostRect = host.getBoundingClientRect();
      shells.forEach((shell) => {
        const p = Number(shell.getAttribute("data-pdf-page"));
        if (!p) return;
        const meta = this.pdfPageMeta[p - 1] || { width: 612, height: 792 };
        const displayW = Math.round(slotW * this.pdfZoom);
        const displayH = Math.round(displayW * (meta.height / Math.max(1, meta.width)));
        shell.style.width = `${displayW}px`;
        shell.style.height = `${displayH}px`;
        shell.style.background = paperBg;
        // Scale fixed-scale text layer via single CSS transform (patch 10)
        const tl = shell.querySelector(".sip-pdf-text-layer");
        if (tl && tl.dataset.baseWidth) {
          const ratio = displayW / Math.max(1, Number(tl.dataset.baseWidth));
          tl.style.transform = `scale(${ratio})`;
        }
        const rect = shell.getBoundingClientRect();
        if (rect.bottom >= hostRect.top - 450 && rect.top <= hostRect.bottom + 450) {
          visible.push({ p, shell });
        }
      });
      for (const { p, shell } of visible) {
        void this.hydratePdfPage(p, shell, slotW, epoch);
      }
      return;
    }

    if (this.pdfObserver) {
      this.pdfObserver.disconnect();
      this.pdfObserver = null;
    }
    this.pdfRenderedPages.clear();
    this.pdfLayoutMode = layoutKey;
    host.replaceChildren();
    host.classList.toggle("sip-pdf-paginated", !isScroll);

    if (!isScroll) {
      // 旧页有双向滚动条时，先让空容器复位，避免新短页沿用旧的可用宽度。
      host.scrollTo(0, 0);
      const spread = document.createElement("div");
      spread.className = "sip-pdf-spread";
      const pages = cols === 2 && this.pdfPage + 1 <= this.pdfTotalPages
        ? [this.pdfPage, this.pdfPage + 1]
        : [this.pdfPage];
      for (const p of pages) {
        const shell = this.createPdfPageShell(p, slotW, paperBg);
        spread.appendChild(shell);
        void this.hydratePdfPage(p, shell, slotW, epoch);
      }
      host.appendChild(spread);
    } else {
      for (let p = 1; p <= this.pdfTotalPages; p++) {
        const shell = this.createPdfPageShell(p, slotW, paperBg);
        host.appendChild(shell);
      }
      this.pdfObserver = new IntersectionObserver(
        (entries) => {
          const curEpoch = this.pdfRenderEpoch;
          const { slotW: curSlotW } = this.computePdfFitWidth();
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const p = Number(entry.target.getAttribute("data-pdf-page"));
            if (p) {
              void this.hydratePdfPage(p, entry.target, curSlotW, curEpoch);
              if (p + 1 <= this.pdfTotalPages) {
                const nextEl = host.querySelector(`[data-pdf-page="${p + 1}"]`);
                if (nextEl) void this.hydratePdfPage(p + 1, nextEl, curSlotW, curEpoch);
              }
            }
          }
          const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio);
          if (visible[0]) {
            const p = Number(visible[0].target.getAttribute("data-pdf-page"));
            if (p && p !== this.pdfPage) {
              this.pdfPage = p;
              this.emitPdfRelocate("scroll");
            }
          }
        },
        { root: host, rootMargin: "420px 0px", threshold: [0.05, 0.5] }
      );
      host.querySelectorAll(".sip-pdf-page-shell").forEach((el) => this.pdfObserver.observe(el));
      const target = host.querySelector(`[data-pdf-page="${this.pdfPage}"]`);
      if (target) {
        target.scrollIntoView({ block: "start" });
        void this.hydratePdfPage(this.pdfPage, target, slotW, epoch);
      }
    }
  }

  createPdfPageShell(pageNum, slotW, paperBg = "#ffffff") {
    const meta = this.pdfPageMeta[pageNum - 1] || { width: 612, height: 792 };
    const ratio = meta.height / Math.max(1, meta.width);
    const displayW = Math.round(slotW * this.pdfZoom);
    const displayH = Math.round(displayW * ratio);

    const shell = document.createElement("div");
    shell.className = "sip-pdf-page-shell";
    shell.setAttribute("data-pdf-page", String(pageNum));
    shell.style.width = `${displayW}px`;
    shell.style.height = `${displayH}px`;
    shell.style.background = paperBg;

    const ph = document.createElement("div");
    ph.className = "sip-pdf-page-placeholder";
    ph.textContent = `第 ${pageNum} 页`;
    shell.appendChild(ph);

    const badge = document.createElement("div");
    badge.className = "sip-pdf-page-badge";
    badge.textContent = `${pageNum} / ${this.pdfTotalPages}`;
    shell.appendChild(badge);

    this.bindPdfRegionSelect(shell, pageNum);
    this.pdfMarkup?.attachToPageShell(shell, pageNum);
    return shell;
  }

  async hydratePdfPage(pageNum, shell, slotW, epoch = this.pdfRenderEpoch) {
    if (!this.pdfDoc || epoch !== this.pdfRenderEpoch) return;
    if (this.pdfRenderedPages.has(pageNum)) return;
    this.pdfRenderedPages.add(pageNum);
    try {
      const page = await this.pdfDoc.getPage(pageNum);
      if (epoch !== this.pdfRenderEpoch || !shell.isConnected) return;
      const baseVp = page.getViewport({ scale: 1 });
      this.pdfPageMeta[pageNum - 1] = { page: pageNum, width: baseVp.width, height: baseVp.height };

      // Stable 1px-rounded page dimensions (patch 08)
      const displayW = Math.round(slotW * this.pdfZoom);
      const displayH = Math.round(displayW * (baseVp.height / Math.max(1, baseVp.width)));
      const pageColors = this.getPdfPageColors();
      shell.style.width = `${displayW}px`;
      shell.style.height = `${displayH}px`;
      shell.style.background = pageColors?.background || "#ffffff";

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const renderScale = (displayW / Math.max(1, baseVp.width)) * dpr;
      const quantizedScale = Math.round(renderScale * 20) / 20;
      const themeKey = pageColors?.cacheKey || "white";
      const cacheKey = `${pageNum}|${quantizedScale}|${themeKey}`;

      let imgUrl = "";
      const cached = this.pdfCanvasCache.get(cacheKey);
      if (cached) {
        imgUrl = cached.url;
        this.putPdfCanvasCache(cacheKey, cached);
      } else {
        const vp = page.getViewport({ scale: renderScale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        const ctx = canvas.getContext("2d", { alpha: false });

        const prevTask = this.pdfActiveTasks.get(pageNum);
        if (prevTask) {
          try { prevTask.task?.cancel?.(); } catch {}
        }
        const renderParams = { canvasContext: ctx, viewport: vp };
        if (pageColors) renderParams.pageColors = pageColors;
        const renderTask = page.render(renderParams);
        this.pdfActiveTasks.set(pageNum, { task: renderTask, epoch });
        try {
          await renderTask.promise;
        } catch (renderErr) {
          if (renderErr?.name === "RenderingCancelledException") {
            canvas.width = canvas.height = 0;
            this.pdfRenderedPages.delete(pageNum);
            return;
          }
          throw renderErr;
        } finally {
          if (this.pdfActiveTasks.get(pageNum)?.task === renderTask) {
            this.pdfActiveTasks.delete(pageNum);
          }
        }
        if (epoch !== this.pdfRenderEpoch || !shell.isConnected) {
          canvas.width = canvas.height = 0;
          return;
        }
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", 0.92));
        imgUrl = blob ? URL.createObjectURL(blob) : canvas.toDataURL("image/jpeg", 0.9);
        canvas.width = canvas.height = 0;
        this.putPdfCanvasCache(cacheKey, { url: imgUrl, width: displayW, height: displayH });
      }

      if (epoch !== this.pdfRenderEpoch || !shell.isConnected) return;
      shell.querySelector(".sip-pdf-page-placeholder")?.remove();

      // Atomic swap of page image (keeps old image on screen until new frame is ready)
      let img = shell.querySelector("img.sip-pdf-page-img");
      if (!img) {
        img = document.createElement("img");
        img.className = "sip-pdf-page-img";
        shell.prepend(img);
      }
      img.src = imgUrl;

      // Defer text & annotation layer construction slightly so visible page paints first (patch 05)
      const buildOverlays = async () => {
        if (epoch !== this.pdfRenderEpoch || !shell.isConnected) return;
        const existingTl = shell.querySelector(".sip-pdf-text-layer");
        if (existingTl && existingTl.dataset.baseWidth) {
          const ratio = displayW / Math.max(1, Number(existingTl.dataset.baseWidth));
          existingTl.style.transform = `scale(${ratio})`;
          this.paintPdfHighlightsForPage(shell, pageNum, existingTl);
        } else {
          const textContent = await this.getCachedPdfTextContent(page, pageNum);
          if (epoch !== this.pdfRenderEpoch || !shell.isConnected) return;
          const plainText = pdfPageTextForAi(textContent.items);
          this.pdfTextCache.set(pageNum, plainText);
          const kind = pdfPageKind(plainText.length, false);
          shell.setAttribute("data-pdf-kind", kind);

          if (kind === "text") {
            const textLayer = document.createElement("div");
            textLayer.className = "sip-pdf-text-layer";
            textLayer.dataset.baseWidth = String(baseVp.width);
            textLayer.style.width = `${baseVp.width}px`;
            textLayer.style.height = `${baseVp.height}px`;
            textLayer.style.transformOrigin = "0 0";
            textLayer.style.transform = `scale(${displayW / Math.max(1, baseVp.width)})`;
            // 外层只缩放。PDF.js 在未旋转的页坐标中计算字宽、基线和换行。
            const container = document.createElement("div");
            const layer = new TextLayer({ textContentSource: textContent, container, viewport: baseVp });
            // 显式尺寸保留小数页宽，兼容不支持 CSS round() 的 WebView。
            container.style.width = `${baseVp.rawDims.pageWidth * baseVp.userUnit}px`;
            container.style.height = `${baseVp.rawDims.pageHeight * baseVp.userUnit}px`;
            container.style.setProperty("--total-scale-factor", String(baseVp.userUnit));
            await layer.render();
            if (epoch !== this.pdfRenderEpoch || !shell.isConnected) return;
            textLayer.appendChild(container);
            shell.appendChild(textLayer);
            this.bindPdfTextEvents(textLayer, pageNum);
            this.paintPdfHighlightsForPage(shell, pageNum, textLayer);
          }
        }
        // Build internal/external PDF link layer with hover preview (patch 06 + citation preview)
        await this.renderPdfLinksForPage(page, pageNum, shell, baseVp, displayW, epoch);
        // Auto cross-ref supplement for PDFs lacking native Link annotations
        await this.renderPdfAutoXrefsForPage(page, pageNum, shell, baseVp, displayW, epoch);
        // Paint AI smart annotation candidate overlays (distinct dashed style)
        const tlNow = shell.querySelector(".sip-pdf-text-layer");
        if (tlNow) this.paintPdfSmartCandidatesForPage(shell, pageNum, tlNow);
        // Render persistent freehand ink strokes & typed text boxes
        this.pdfMarkup?.renderPage(shell, pageNum);
      };

      if (typeof window.requestIdleCallback === "function") {
        window.requestIdleCallback(() => { void buildOverlays(); }, { timeout: 120 });
      } else {
        setTimeout(() => { void buildOverlays(); }, 0);
      }
    } catch (err) {
      if (err?.name === "RenderingCancelledException") return;
      this.pdfRenderedPages.delete(pageNum);
      const ph = shell.querySelector(".sip-pdf-page-placeholder");
      if (ph) ph.textContent = `第 ${pageNum} 页渲染失败：${err?.message || err}`;
    }
  }

  async resolvePdfDestPage(dest) {
    if (!this.pdfDoc || !dest) return null;
    try {
      const resolved = typeof dest === "string" ? await this.pdfDoc.getDestination(dest) : dest;
      if (!Array.isArray(resolved) || !resolved[0]) return null;
      const idx = typeof resolved[0] === "number" ? resolved[0] : await this.pdfDoc.getPageIndex(resolved[0]);
      if (!Number.isInteger(idx)) return null;
      const pageNum = idx + 1;
      const yPdf = typeof resolved[3] === "number" ? resolved[3] : null;
      return { pageNum, yPdf };
    } catch {
      return null;
    }
  }

  async renderPdfLinksForPage(page, pageNum, shell, baseVp, displayW, epoch) {
    if (!this.pdfDoc || epoch !== this.pdfRenderEpoch || !shell.isConnected) return;
    const annots = await this.getCachedPdfAnnotations(page, pageNum);
    if (epoch !== this.pdfRenderEpoch || !shell.isConnected) return;
    shell.querySelector(".sip-pdf-link-layer")?.remove();
    const links = annots.filter((a) => a && a.subtype === "Link" && Array.isArray(a.rect) && (a.dest || a.url));
    if (!links.length) return;

    const scale = displayW / Math.max(1, baseVp.width);
    const layer = document.createElement("div");
    layer.className = "sip-pdf-link-layer";
    for (const link of links) {
      const rect = baseVp.convertToViewportRectangle(link.rect);
      const x0 = Math.min(rect[0], rect[2]) * scale;
      const y0 = Math.min(rect[1], rect[3]) * scale;
      const w = Math.max(6, Math.abs(rect[2] - rect[0]) * scale);
      const h = Math.max(6, Math.abs(rect[3] - rect[1]) * scale);
      const a = document.createElement("a");
      a.className = "sip-pdf-link";
      a.style.left = `${x0}px`;
      a.style.top = `${y0}px`;
      a.style.width = `${w}px`;
      a.style.height = `${h}px`;

      if (link.dest) {
        a.addEventListener("mouseenter", (ev) => {
          clearTimeout(this.pdfHoverTimer);
          this.pdfHoverTimer = setTimeout(() => {
            void this.showPdfLinkPreview(link.dest, ev.clientX, ev.clientY);
          }, 260);
        });
        a.addEventListener("mouseleave", () => {
          clearTimeout(this.pdfHoverTimer);
          this.hidePdfLinkPreview();
        });
        a.addEventListener("click", async (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          this.hidePdfLinkPreview();
          const target = await this.resolvePdfDestPage(link.dest);
          if (!target) return;
          if (target.pageNum !== this.pdfPage) {
            this.pushPdfReturnPoint(this.pdfPage);
            await this.navigate({ action: "gotoPage", target: target.pageNum });
          }
        });
      } else if (link.url) {
        a.title = link.url;
        a.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          postToHost("openExternalUrl", { url: link.url });
        });
      }
      layer.appendChild(a);
    }
    shell.appendChild(layer);
  }

  async captureFullPdfPageSelection(pageNum) {
    if (this.mode !== "pdf" || !this.pdfDoc) return;
    const p = Math.max(1, Math.min(this.pdfTotalPages, Number(pageNum) || this.pdfPage || 1));
    const norm = { x: 0, y: 0, width: 1, height: 1 };
    const { imageDataUrl, imageBase64 } = await this.capturePdfRegionImage(p, norm);
    const pageText = this.pdfTextCache.get(p) || "";
    const surrounding = pageText.slice(0, 600);
    const label = `[整页截图 · 第 ${p} 页]`;
    postToHost("pdfRegionSelected", {
      page: p,
      cfi: `pdf-page:${p}#region=0,0,1,1`,
      regionRect: norm,
      label,
      surrounding,
      imageDataUrl,
      imageBase64,
      rect: {
        x: Math.round(window.innerWidth * 0.5 - 80),
        y: Math.round(window.innerHeight * 0.35),
        width: 160,
        height: 40,
      },
    });
  }

  /** Capture a high-res true-color (white paper, no dark-mode inversion) crop of a PDF page region. */
  async capturePdfRegionImage(pageNum, normRect) {
    if (!this.pdfDoc) return { imageDataUrl: "", imageBase64: "" };
    try {
      const page = await this.pdfDoc.getPage(pageNum);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.min(2.2, 1600 / Math.max(1, baseVp.width, baseVp.height));
      const vp = page.getViewport({ scale });
      const fullCanvas = document.createElement("canvas");
      fullCanvas.width = Math.max(1, Math.round(vp.width));
      fullCanvas.height = Math.max(1, Math.round(vp.height));
      const fullCtx = fullCanvas.getContext("2d", { alpha: false });
      fullCtx.fillStyle = "#ffffff";
      fullCtx.fillRect(0, 0, fullCanvas.width, fullCanvas.height);
      await page.render({ canvasContext: fullCtx, viewport: vp }).promise;

      const sx = Math.max(0, Math.floor((normRect?.x ?? 0) * fullCanvas.width));
      const sy = Math.max(0, Math.floor((normRect?.y ?? 0) * fullCanvas.height));
      const sw = Math.max(1, Math.min(fullCanvas.width - sx, Math.round((normRect?.width ?? 1) * fullCanvas.width)));
      const sh = Math.max(1, Math.min(fullCanvas.height - sy, Math.round((normRect?.height ?? 1) * fullCanvas.height)));

      const cropCanvas = document.createElement("canvas");
      cropCanvas.width = sw;
      cropCanvas.height = sh;
      const cropCtx = cropCanvas.getContext("2d", { alpha: false });
      cropCtx.fillStyle = "#ffffff";
      cropCtx.fillRect(0, 0, sw, sh);
      cropCtx.drawImage(fullCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

      const imageDataUrl = cropCanvas.toDataURL("image/png");
      const jpegUrl = cropCanvas.toDataURL("image/jpeg", 0.9);
      const imageBase64 = jpegUrl.includes(",") ? jpegUrl.split(",")[1] : "";

      fullCanvas.width = fullCanvas.height = 0;
      cropCanvas.width = cropCanvas.height = 0;
      return { imageDataUrl, imageBase64 };
    } catch {
      return { imageDataUrl: "", imageBase64: "" };
    }
  }

  /** High-resolution white-paper PDF page/figure lightbox with wheel zoom, pan, Esc close & Save PNG. */
  async openPdfPageLightbox(pageNum, highlightRect = null) {
    if (!this.pdfDoc) return;
    const p = Math.max(1, Math.min(this.pdfTotalPages, Number(pageNum) || this.pdfPage || 1));
    document.getElementById("sip-pdf-lightbox")?.remove();

    const overlay = document.createElement("div");
    overlay.id = "sip-pdf-lightbox";
    overlay.className = "sip-pdf-lightbox";

    const bar = document.createElement("div");
    bar.className = "sip-pdf-lightbox-bar";
    const title = document.createElement("span");
    title.className = "sip-pdf-lightbox-title";
    title.textContent = `原页高清灯箱 · 第 ${p} / ${this.pdfTotalPages} 页`;

    const controls = document.createElement("div");
    controls.className = "sip-pdf-lightbox-controls";
    let zoom = 1.0;
    const zoomLabel = document.createElement("span");
    zoomLabel.className = "sip-pdf-lightbox-zoom";
    zoomLabel.textContent = "100%";

    const stage = document.createElement("div");
    stage.className = "sip-pdf-lightbox-stage";
    const wrap = document.createElement("div");
    wrap.className = "sip-pdf-lightbox-page";
    const img = document.createElement("img");
    img.alt = `第 ${p} 页原图`;
    wrap.appendChild(img);

    if (highlightRect && typeof highlightRect.x === "number") {
      const box = document.createElement("div");
      box.className = "sip-pdf-lightbox-target";
      box.style.left = `${highlightRect.x * 100}%`;
      box.style.top = `${highlightRect.y * 100}%`;
      box.style.width = `${highlightRect.width * 100}%`;
      box.style.height = `${highlightRect.height * 100}%`;
      wrap.appendChild(box);
    }
    stage.appendChild(wrap);

    const applyZoom = (next) => {
      zoom = Math.max(0.25, Math.min(4.0, Number(next.toFixed(2))));
      wrap.style.transform = `scale(${zoom})`;
      zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    };

    const mkBtn = (label, onClick) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "sip-pdf-lightbox-btn";
      b.textContent = label;
      b.addEventListener("click", onClick);
      return b;
    };

    controls.appendChild(mkBtn("−", () => applyZoom(zoom - 0.25)));
    controls.appendChild(zoomLabel);
    controls.appendChild(mkBtn("+", () => applyZoom(zoom + 0.25)));
    controls.appendChild(mkBtn("100%", () => applyZoom(1.0)));
    controls.appendChild(
      mkBtn("保存 PNG", async () => {
        const res = await this.capturePdfRegionImage(
          p,
          highlightRect && typeof highlightRect.x === "number"
            ? highlightRect
            : { x: 0, y: 0, width: 1, height: 1 }
        );
        postToHost("saveBookImage", { src: `pdf-page-${p}`, dataUrl: res.imageDataUrl });
      })
    );
    controls.appendChild(mkBtn("关闭", () => overlay.remove()));

    bar.appendChild(title);
    bar.appendChild(controls);
    overlay.appendChild(bar);
    overlay.appendChild(stage);
    document.body.appendChild(overlay);

    // Wheel zoom
    stage.addEventListener(
      "wheel",
      (ev) => {
        ev.preventDefault();
        applyZoom(zoom + (ev.deltaY < 0 ? 0.15 : -0.15));
      },
      { passive: false }
    );

    // Drag to pan
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origSL = 0;
    let origST = 0;
    stage.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      dragging = true;
      startX = ev.clientX;
      startY = ev.clientY;
      origSL = stage.scrollLeft;
      origST = stage.scrollTop;
    });
    window.addEventListener("mousemove", (ev) => {
      if (!dragging || !overlay.isConnected) return;
      stage.scrollLeft = origSL - (ev.clientX - startX);
      stage.scrollTop = origST - (ev.clientY - startY);
    });
    window.addEventListener("mouseup", () => {
      dragging = false;
    });

    overlay.addEventListener("click", (ev) => {
      if (ev.target === overlay) overlay.remove();
    });

    try {
      const page = await this.pdfDoc.getPage(p);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.min(2.4, 2000 / Math.max(1, baseVp.width));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext("2d", { alpha: false });
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      if (!overlay.isConnected) {
        canvas.width = canvas.height = 0;
        return;
      }
      img.src = canvas.toDataURL("image/png");
      wrap.style.width = `${Math.round(baseVp.width * 1.25)}px`;
      wrap.style.height = `${Math.round(baseVp.height * 1.25)}px`;
      canvas.width = canvas.height = 0;
      if (highlightRect && typeof highlightRect.y === "number") {
        setTimeout(() => {
          const targetY = (highlightRect.y + highlightRect.height / 2) * wrap.offsetHeight;
          stage.scrollTop = Math.max(0, targetY - stage.clientHeight / 2);
        }, 40);
      }
    } catch {}
  }

  /** Supplement PDFs lacking native Link annotations with regex cross-reference hotspots (Fig/Table/Eq/[N]). */
  async renderPdfAutoXrefsForPage(page, pageNum, shell, baseVp, displayW, epoch) {
    if (!this.pdfDoc || epoch !== this.pdfRenderEpoch || !shell.isConnected) return;
    shell.querySelector(".sip-pdf-xref-layer")?.remove();
    const textLayer = shell.querySelector(".sip-pdf-text-layer");
    if (!textLayer) return;

    const textContent = await this.getCachedPdfTextContent(page, pageNum);
    if (epoch !== this.pdfRenderEpoch || !shell.isConnected) return;
    const blocks = extractPdfPageBlocks(page, pageNum, textContent);
    this.pdfXrefIndex.indexPage(pageNum, blocks, this.pdfTextCache.get(pageNum) || "");

    const existingLinks = Array.from(shell.querySelectorAll(".sip-pdf-link")).map((el) =>
      el.getBoundingClientRect()
    );
    const shellRect = shell.getBoundingClientRect();
    const layer = document.createElement("div");
    layer.className = "sip-pdf-xref-layer";
    const spans = Array.from(textLayer.querySelectorAll("span"));
    let count = 0;

    for (const span of spans) {
      if (count >= 48) break;
      const txt = span.textContent || "";
      if (txt.length < 3 || txt.length > 140) continue;
      const refs = extractTextCrossRefs(txt);
      if (!refs.length) continue;
      const sr = span.getBoundingClientRect();
      if (sr.width < 6 || sr.height < 6) continue;
      const covered = existingLinks.some(
        (lr) =>
          lr.left < sr.right && lr.right > sr.left && lr.top < sr.bottom && lr.bottom > sr.top
      );
      if (covered) continue;

      const ref = refs[0];
      const relL = sr.left - shellRect.left;
      const relT = sr.top - shellRect.top;
      const a = document.createElement("button");
      a.type = "button";
      a.className = "sip-pdf-xref-link";
      a.style.left = `${relL}px`;
      a.style.top = `${relT}px`;
      a.style.width = `${sr.width}px`;
      a.style.height = `${sr.height}px`;
      a.addEventListener("mouseenter", (ev) => {
        const target = this.pdfXrefIndex.resolveTarget(ref);
        if (target) {
          this.showXrefSnippetCard(target.label, target.snippet, target.pageNum, ev.clientX, ev.clientY);
        } else if (ref.kind === "citation") {
          const backs = this.pdfXrefIndex.resolveBackrefs(ref.id);
          if (backs.length) {
            this.showXrefSnippetCard(
              `引用回跳 [${ref.id}]`,
              `正文第 ${backs.join("、")} 页引用了该条目（点击跳回）`,
              backs[0],
              ev.clientX,
              ev.clientY
            );
          }
        }
      });
      a.addEventListener("mouseleave", () => this.hidePdfLinkPreview());
      a.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this.hidePdfLinkPreview();
        const target = this.pdfXrefIndex.resolveTarget(ref);
        if (target && target.pageNum !== pageNum) {
          this.pushPdfReturnPoint(pageNum);
          void this.navigate({ action: "gotoPage", target: target.pageNum });
          return;
        }
        if (ref.kind === "citation") {
          const backs = this.pdfXrefIndex.resolveBackrefs(ref.id).filter((bp) => bp !== pageNum);
          if (backs.length) {
            this.pushPdfReturnPoint(pageNum);
            void this.navigate({ action: "gotoPage", target: backs[0] });
          }
        }
      });
      layer.appendChild(a);
      count++;
    }
    if (count > 0) shell.appendChild(layer);
  }

  showXrefSnippetCard(label, snippet, pageNum, clientX, clientY) {
    this.hidePdfLinkPreview();
    const card = document.createElement("div");
    card.className = "sip-pdf-ref-preview";
    const head = document.createElement("div");
    head.className = "sip-pdf-ref-preview-head";
    head.textContent = `${label} · 第 ${pageNum} 页（点击跳转）`;
    const body = document.createElement("div");
    body.className = "sip-pdf-xref-snippet";
    body.textContent = snippet || "暂无预览文本";
    card.appendChild(head);
    card.appendChild(body);
    const left = Math.max(12, Math.min(window.innerWidth - 360, clientX + 14));
    const top = Math.max(12, Math.min(window.innerHeight - 160, clientY + 14));
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    document.body.appendChild(card);
    this.pdfHoverPreviewEl = card;
  }

  setPdfSmartCandidates(candidates) {
    this.pdfSmartCandidates = Array.isArray(candidates) ? candidates : [];
    document.querySelectorAll(".sip-pdf-page-shell").forEach((shell) => {
      const p = Number(shell.getAttribute("data-pdf-page"));
      const tl = shell.querySelector(".sip-pdf-text-layer");
      if (p && tl) this.paintPdfSmartCandidatesForPage(shell, p, tl);
    });
  }

  /** Render translucent dashed AI smart-annotation candidate overlays distinct from user highlights. */
  paintPdfSmartCandidatesForPage(shell, pageNum, textLayer) {
    shell.querySelector(".sip-pdf-smart-layer")?.remove();
    const list = (this.pdfSmartCandidates || []).filter(
      (c) => !c.page || Number(c.page) === pageNum
    );
    if (!list.length || !textLayer) return;

    const layer = document.createElement("div");
    layer.className = "sip-pdf-smart-layer";
    const shellRect = shell.getBoundingClientRect();
    const spans = Array.from(textLayer.querySelectorAll("span"));

    for (const cand of list) {
      const needle = String(cand.quote || "").replace(/\s+/g, "").toLowerCase();
      if (needle.length < 2) continue;
      const color = ["yellow", "green", "blue", "red"].includes(cand.color)
        ? cand.color
        : "yellow";
      const isUnderline = cand.type === "underline";
      let matched = 0;
      for (const span of spans) {
        const st = (span.textContent || "").replace(/\s+/g, "").toLowerCase();
        if (st.length < 2) continue;
        const hit =
          (needle.length >= 6 && needle.includes(st) && st.length >= 3) ||
          st.includes(needle.slice(0, Math.min(12, needle.length)));
        if (!hit) continue;
        const sr = span.getBoundingClientRect();
        if (sr.width < 2 || sr.height < 2) continue;
        const box = document.createElement("div");
        box.className = `${isUnderline ? "sip-pdf-smart-ul" : "sip-pdf-smart-hl"} sip-smart-${color}`;
        box.style.left = `${sr.left - shellRect.left}px`;
        box.style.top = `${sr.top - shellRect.top}px`;
        box.style.width = `${sr.width}px`;
        box.style.height = `${sr.height}px`;
        box.addEventListener("click", (ev) => {
          ev.stopPropagation();
          postToHost("pdfSmartCandidateClick", { id: cand.id });
        });
        layer.appendChild(box);
        matched++;
        if (matched >= 10) break;
      }
    }
    if (layer.childNodes.length) shell.appendChild(layer);
  }

  hidePdfLinkPreview() {
    clearTimeout(this.pdfHoverTimer);
    this.pdfHoverPreviewEl?.remove();
    this.pdfHoverPreviewEl = null;
  }

  async showPdfLinkPreview(dest, clientX, clientY) {
    const target = await this.resolvePdfDestPage(dest);
    if (!target || !this.pdfDoc) return;
    try {
      const page = await this.pdfDoc.getPage(target.pageNum);
      const baseVp = page.getViewport({ scale: 1 });
      const previewW = 340;
      const scale = previewW / Math.max(1, baseVp.width);
      const vp = page.getViewport({ scale: scale * Math.min(2, window.devicePixelRatio || 1) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const pageColors = this.getPdfPageColors();
      const renderParams = { canvasContext: canvas.getContext("2d", { alpha: false }), viewport: vp };
      if (pageColors) renderParams.pageColors = pageColors;
      await page.render(renderParams).promise;
      const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
      canvas.width = canvas.height = 0;

      this.hidePdfLinkPreview();
      const card = document.createElement("div");
      card.className = "sip-pdf-ref-preview";
      const header = document.createElement("div");
      header.className = "sip-pdf-ref-preview-head";
      header.textContent = `引用预览 · 第 ${target.pageNum} 页（点击跳转）`;
      const imgWrap = document.createElement("div");
      imgWrap.className = "sip-pdf-ref-preview-body";
      const img = document.createElement("img");
      img.src = dataUrl;
      img.style.width = `${previewW}px`;
      if (target.yPdf != null) {
        const yRatio = Math.max(0, Math.min(0.75, 1 - target.yPdf / Math.max(1, baseVp.height)));
        img.style.marginTop = `-${Math.round(yRatio * baseVp.height * scale)}px`;
      }
      imgWrap.appendChild(img);
      card.appendChild(header);
      card.appendChild(imgWrap);

      const left = Math.max(12, Math.min(window.innerWidth - previewW - 24, clientX + 14));
      const top = Math.max(12, Math.min(window.innerHeight - 260, clientY + 14));
      card.style.left = `${left}px`;
      card.style.top = `${top}px`;
      document.body.appendChild(card);
      this.pdfHoverPreviewEl = card;
    } catch {}
  }

  pushPdfReturnPoint(fromPage) {
    this.pdfReturnStack.push(fromPage);
    if (this.pdfReturnStack.length > 10) this.pdfReturnStack.shift();
    this.renderPdfReturnPill();
  }

  renderPdfReturnPill() {
    this.pdfReturnPillEl?.remove();
    this.pdfReturnPillEl = null;
    if (!this.pdfReturnStack.length) return;
    const prevPage = this.pdfReturnStack[this.pdfReturnStack.length - 1];
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = "sip-pdf-return-pill";
    pill.textContent = `↩ 返回第 ${prevPage} 页`;
    pill.addEventListener("click", () => {
      const target = this.pdfReturnStack.pop();
      this.renderPdfReturnPill();
      if (target) void this.navigate({ action: "gotoPage", target });
    });
    document.body.appendChild(pill);
    this.pdfReturnPillEl = pill;
  }

  async exportAnnotatedPdf(requestId) {
    if (this.mode !== "pdf" || !this.pdfDoc) {
      postToHost("annotatedPdfReady", { requestId, error: "当前文档不是 PDF" });
      return;
    }
    try {
      const { bytes, exported, skipped } = await buildAnnotatedPdfBytes(this.pdfDoc, this.highlights);
      let binary = "";
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      const base64 = btoa(binary);
      postToHost("annotatedPdfReady", { requestId, base64, exported, skipped });
    } catch (err) {
      postToHost("annotatedPdfReady", { requestId, error: String(err?.message || err) });
    }
  }

  /** Trigger region marquee selection when in `region` tool mode (no Alt needed) OR while holding Option/Alt. */
  bindPdfRegionSelect(shell, pageNum) {
    if (shell.dataset.regionBound === "1") return;
    shell.dataset.regionBound = "1";
    shell.addEventListener("mousedown", (ev) => {
      const regionMode = this.pdfMarkup?.toolMode === "region";
      if ((!regionMode && !ev.altKey) || ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      const shellRect = shell.getBoundingClientRect();
      const startX = ev.clientX - shellRect.left;
      const startY = ev.clientY - shellRect.top;
      const box = document.createElement("div");
      box.className = "sip-pdf-region-marquee";
      box.style.left = `${startX}px`;
      box.style.top = `${startY}px`;
      box.style.width = "0px";
      box.style.height = "0px";
      shell.appendChild(box);

      const onMove = (me) => {
        const curX = Math.max(0, Math.min(shellRect.width, me.clientX - shellRect.left));
        const curY = Math.max(0, Math.min(shellRect.height, me.clientY - shellRect.top));
        box.style.left = `${Math.min(startX, curX)}px`;
        box.style.top = `${Math.min(startY, curY)}px`;
        box.style.width = `${Math.abs(curX - startX)}px`;
        box.style.height = `${Math.abs(curY - startY)}px`;
      };

      const onUp = (ue) => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        const endX = Math.max(0, Math.min(shellRect.width, ue.clientX - shellRect.left));
        const endY = Math.max(0, Math.min(shellRect.height, ue.clientY - shellRect.top));
        const x = Math.min(startX, endX);
        const y = Math.min(startY, endY);
        const w = Math.abs(endX - startX);
        const h = Math.abs(endY - startY);
        box.remove();
        if (w < 18 || h < 18) return;
        const norm = {
          x: Number((x / Math.max(1, shellRect.width)).toFixed(4)),
          y: Number((y / Math.max(1, shellRect.height)).toFixed(4)),
          width: Number((w / Math.max(1, shellRect.width)).toFixed(4)),
          height: Number((h / Math.max(1, shellRect.height)).toFixed(4)),
        };
        const pageText = this.pdfTextCache.get(pageNum) || "";
        const surrounding = pageText.slice(0, 600);
        const label = `[图表区域 · 第 ${pageNum} 页]`;
        void this.capturePdfRegionImage(pageNum, norm).then(({ imageDataUrl, imageBase64 }) => {
          postToHost("pdfRegionSelected", {
            page: pageNum,
            cfi: `pdf-page:${pageNum}#region=${norm.x},${norm.y},${norm.width},${norm.height}`,
            regionRect: norm,
            label,
            surrounding,
            imageDataUrl,
            imageBase64,
            rect: {
              x: Math.round(shellRect.left + x),
              y: Math.round(shellRect.top + y),
              width: Math.round(w),
              height: Math.round(h),
            },
          });
        });
      };

      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }

  async flashPdfQuote(pageNum, quote) {
    if (this.mode !== "pdf" || !this.pdfDoc) return;
    const p = Math.max(1, Math.min(this.pdfTotalPages, Number(pageNum) || 1));
    if (p !== this.pdfPage) {
      this.pushPdfReturnPoint(this.pdfPage);
      await this.navigate({ action: "gotoPage", target: p });
    }
    const needle = String(quote || "").replace(/\s+/g, "").slice(0, 28).toLowerCase();
    if (!needle) return;
    // Wait briefly for text layer hydration
    for (let attempt = 0; attempt < 8; attempt++) {
      const shell = document.querySelector(`.sip-pdf-page-shell[data-pdf-page="${p}"]`);
      const tl = shell?.querySelector(".sip-pdf-text-layer");
      if (shell && tl) {
        const spans = Array.from(tl.querySelectorAll("span"));
        const shellRect = shell.getBoundingClientRect();
        const flashLayer = document.createElement("div");
        flashLayer.className = "sip-pdf-citation-flash-layer";
        let matched = 0;
        let firstTop = null;
        for (const span of spans) {
          const st = (span.textContent || "").replace(/\s+/g, "").toLowerCase();
          if (!st || st.length < 2) continue;
          if (needle.includes(st) || st.includes(needle.slice(0, 12))) {
            const sr = span.getBoundingClientRect();
            if (sr.width < 2 || sr.height < 2) continue;
            const box = document.createElement("div");
            box.className = "sip-pdf-citation-flash";
            box.style.left = `${sr.left - shellRect.left}px`;
            box.style.top = `${sr.top - shellRect.top}px`;
            box.style.width = `${sr.width}px`;
            box.style.height = `${sr.height}px`;
            flashLayer.appendChild(box);
            if (firstTop == null) firstTop = sr.top;
            matched++;
            if (matched >= 14) break;
          }
        }
        if (matched > 0) {
          shell.querySelector(".sip-pdf-citation-flash-layer")?.remove();
          shell.appendChild(flashLayer);
          setTimeout(() => flashLayer.remove(), 2600);
        }
        return;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  bindPdfTextEvents(textLayer, pageNum) {
    // 合并双击的两次 mouseup。下一次拖选不继承查词状态。
    let pendingSelection;
    textLayer.addEventListener("mouseup", (event) => {
      clearTimeout(pendingSelection);
      pendingSelection = setTimeout(() => {
        if (!textLayer.isConnected) return;
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || !sel.rangeCount) {
          if (this.activeSelection) {
            this.activeSelection = null;
            postToHost("selectionCleared");
          }
          return;
        }
        // Join PDF soft line-break hyphens (e.g. "in-\nteresting" -> "interesting") before collapsing whitespace
        const rawSel = sel.toString().replace(/([a-zA-Z])-\s*[\r\n]+\s*([a-zA-Z])/g, "$1$2");
        const text = rawSel.replace(/\s+/g, " ").trim();
        if (!text) return;
        const range = sel.getRangeAt(0);
        const r = range.getBoundingClientRect();
        const pageText = this.pdfTextCache.get(pageNum) || text;
        const pos = pageText.indexOf(text.slice(0, 24));
        const sentence = pos >= 0 ? sentenceAround(pageText, pos, pos + text.length) : text;
        const cfi = `pdf-page:${pageNum}`;
        this.activeSelection = { text, sentence, cfi, page: pageNum };
        const isDblClick =
          event.detail === 2 &&
          text.length <= 36 &&
          /[a-zA-Z]/.test(text) &&
          text.split(/\s+/).length <= 3;
        postToHost("selection", {
          text,
          sentence,
          cfi,
          page: pageNum,
          trigger: isDblClick ? "dblclick" : "drag",
          rect: {
            x: Math.round(r.left),
            y: Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height),
          },
        });
      }, 15);
    });
  }

  paintPdfHighlightsForPage(shell, pageNum, textLayer) {
    shell.querySelector(".sip-pdf-highlight-layer")?.remove();
    const pageHls = this.highlights.filter(
      (h) => Number(h.locationPage) === pageNum || h.locationCfi === `pdf-page:${pageNum}`
    );
    if (!pageHls.length || !textLayer) return;

    const hlLayer = document.createElement("div");
    hlLayer.className = "sip-pdf-highlight-layer";
    const shellRect = shell.getBoundingClientRect();
    const spans = Array.from(textLayer.querySelectorAll("span"));

    for (const hl of pageHls) {
      const fill = HIGHLIGHT_FILLS[hl.colorId || "amber"] || HIGHLIGHT_FILLS.amber;
      const stroke = HIGHLIGHT_STROKES[hl.colorId || "amber"] || HIGHLIGHT_STROKES.amber;
      const hlStyle = hl.style || "marker";
      const noteText = String(hl.note || "").trim();
      // Support figure/table/formula box region annotations (`pdf-page:N#region=x,y,w,h`)
      const regMatch = /#region=([\d.]+),([\d.]+),([\d.]+),([\d.]+)/.exec(String(hl.locationCfi || ""));
      if (regMatch) {
        const box = document.createElement("div");
        box.className = "sip-pdf-hl-rect sip-pdf-hl-region";
        box.setAttribute("data-hl-id", hl.id);
        box.style.left = `${Number(regMatch[1]) * 100}%`;
        box.style.top = `${Number(regMatch[2]) * 100}%`;
        box.style.width = `${Number(regMatch[3]) * 100}%`;
        box.style.height = `${Number(regMatch[4]) * 100}%`;
        box.style.background = fill;
        box.addEventListener("click", (e) => {
          e.stopPropagation();
          const br = box.getBoundingClientRect();
          postToHost("highlightClick", {
            id: hl.id,
            rect: { x: Math.round(br.left), y: Math.round(br.top), width: Math.round(br.width), height: Math.round(br.height) },
          });
        });
        hlLayer.appendChild(box);
        continue;
      }
      const needle = String(hl.quoteOrig || "").replace(/\s+/g, "").slice(0, 28).toLowerCase();
      if (!needle) continue;
      let lastBoxRect = null;
      for (const span of spans) {
        const st = (span.textContent || "").replace(/\s+/g, "").toLowerCase();
        if (!st) continue;
        if (needle.includes(st) && st.length >= 2 || st.includes(needle.slice(0, 10))) {
          const sr = span.getBoundingClientRect();
          if (sr.width < 2 || sr.height < 2) continue;
          const box = document.createElement("div");
          box.className = "sip-pdf-hl-rect" + (hlStyle === "underline" ? " sip-pdf-hl-underline" : hlStyle === "wavy" ? " sip-pdf-hl-wavy" : "");
          box.setAttribute("data-hl-id", hl.id);
          const relL = sr.left - shellRect.left;
          const relT = sr.top - shellRect.top;
          box.style.left = `${relL}px`;
          box.style.top = `${relT}px`;
          box.style.width = `${sr.width}px`;
          box.style.height = `${sr.height}px`;
          box.style.setProperty("--sip-hl-stroke", stroke);
          if (hlStyle === "wavy") {
            box.style.backgroundImage = makeWavyDataUri(stroke);
          } else if (hlStyle === "marker") {
            box.style.background = fill;
          }
          box.addEventListener("click", (e) => {
            e.stopPropagation();
            const br = box.getBoundingClientRect();
            postToHost("highlightClick", {
              id: hl.id,
              rect: { x: Math.round(br.left), y: Math.round(br.top), width: Math.round(br.width), height: Math.round(br.height) },
            });
          });
          hlLayer.appendChild(box);
          lastBoxRect = { left: relL, top: relT, width: sr.width, height: sr.height };
        }
      }
      if (noteText && lastBoxRect) {
        const badge = document.createElement("span");
        badge.className = "sip-note-badge";
        badge.textContent = "·";
        badge.style.setProperty("--sip-hl-stroke", stroke);
        badge.style.left = `${Math.round(lastBoxRect.left + lastBoxRect.width + 2)}px`;
        badge.style.top = `${Math.round(lastBoxRect.top - 2)}px`;
        badge.addEventListener("mouseenter", () => showNoteTooltip(badge.getBoundingClientRect(), noteText));
        badge.addEventListener("mouseleave", hideNoteTooltip);
        badge.addEventListener("click", (e) => {
          e.stopPropagation();
          hideNoteTooltip();
          const br = badge.getBoundingClientRect();
          postToHost("highlightClick", {
            id: hl.id,
            rect: { x: Math.round(br.left), y: Math.round(br.top), width: Math.round(br.width), height: Math.round(br.height) },
          });
        });
        hlLayer.appendChild(badge);
      }
    }
    shell.appendChild(hlLayer);
  }

  emitPdfRelocate(reason = "") {
    const fraction = this.pdfTotalPages > 1
      ? (this.pdfPage - 1) / (this.pdfTotalPages - 1)
      : 1;
    postToHost("relocate", {
      cfi: `pdf-page:${this.pdfPage}`,
      fraction,
      page: this.pdfPage,
      totalPages: this.pdfTotalPages,
      chapterTitle: `第 ${this.pdfPage} 页`,
      chapterIndex: this.pdfPage - 1,
      reason,
    });
    this.pdfFourView?.onOriginalPageChanged(this.pdfPage);
  }

  // ── Unified Commands ─────────────────────────────────────────────────────
  async navigate(cmd) {
    const rawAction = cmd.action;
    const action =
      rawAction === "left"
        ? this.isRtlBook()
          ? "next"
          : "prev"
        : rawAction === "right"
          ? this.isRtlBook()
            ? "prev"
            : "next"
          : rawAction;
    if (this.mode === "pdf") {
      const step = this.appearance.readMode !== "scroll" && this.appearance.columns === "2" ? 2 : 1;
      let next = this.pdfPage;
      if (action === "next") next = Math.min(this.pdfTotalPages, this.pdfPage + step);
      else if (action === "prev") next = Math.max(1, this.pdfPage - step);
      else if (action === "gotoPage") next = Math.max(1, Math.min(this.pdfTotalPages, Number(cmd.target) || 1));
      else if (action === "gotoFraction") next = Math.max(1, Math.min(this.pdfTotalPages, Math.round((Number(cmd.target) || 0) * (this.pdfTotalPages - 1)) + 1));
      else if (action === "gotoHref" || action === "gotoCfi") {
        const m = /^pdf-page:(\d+)/.exec(String(cmd.target || ""));
        if (m) next = Math.max(1, Math.min(this.pdfTotalPages, Number(m[1])));
      }
      if (next !== this.pdfPage || action === "gotoPage" || action === "gotoCfi" || action === "gotoHref") {
        this.pdfPage = next;
        if (this.appearance.readMode === "scroll") {
          const el = document.querySelector(`[data-pdf-page="${this.pdfPage}"]`);
          el?.scrollIntoView({ behavior: "smooth", block: "start" });
        } else {
          await this.renderPdfLayout();
        }
        this.emitPdfRelocate(action);
      }
      return;
    }

    const view = this.foliateView;
    if (!view) return;
    try {
      if (action === "next") await view.next();
      else if (action === "prev") await view.prev();
      else if (action === "gotoCfi" || action === "gotoHref") await view.goTo(cmd.target);
      else if (action === "gotoFraction") await view.goToFraction(Math.max(0, Math.min(1, Number(cmd.target) || 0)));
      else if (action === "gotoPage") await view.goTo(Math.max(0, (Number(cmd.target) || 1) - 1));
    } catch (err) {
      console.warn("navigate failed:", err);
    }
  }

  async setAppearance(next) {
    const prevMode = this.appearance.readMode;
    const prevCols = this.appearance.columns;
    const prevBg = this.appearance.bg;
    const prevText = this.appearance.text;
    this.appearance = { ...this.appearance, ...next };
    applyRootTheme(this.appearance);

    if (this.mode === "foliate" && this.foliateView) {
      this.applyFoliateLayout();
      const css = buildSectionCss(this.appearance);
      this.foliateView.renderer?.setStyles?.(css);
      for (const item of this.foliateView.renderer?.getContents?.() || []) {
        if (item.doc) this.injectSectionStyle(item.doc);
      }
    } else if (this.mode === "pdf") {
      const layoutChanged = prevMode !== this.appearance.readMode || prevCols !== this.appearance.columns;
      const colorChanged = prevBg !== this.appearance.bg || prevText !== this.appearance.text;
      if (layoutChanged) {
        await this.renderPdfLayout({ reuseShells: false });
      } else if (colorChanged) {
        await this.renderPdfLayout({ reuseShells: true });
      }
    }
  }

  async setPdfZoom(scale) {
    if (this.mode !== "pdf") return;
    const nextZoom = Math.round(Math.max(0.5, Math.min(3.0, Number(scale) || 1.0)) * 100) / 100;
    if (Math.abs(nextZoom - this.pdfZoom) < 0.005) return;
    this.pdfZoom = nextZoom;
    await this.renderPdfLayout({ reuseShells: true });
    postToHost("pdfZoomChanged", { zoom: this.pdfZoom });
  }

  syncHighlights(items) {
    this.highlights = Array.isArray(items) ? items : [];

    if (this.mode === "foliate" && this.foliateView) {
      // Repaint current highlights
      this.repaintFoliateHighlights();
    } else if (this.mode === "pdf") {
      document.querySelectorAll(".sip-pdf-page-shell").forEach((shell) => {
        const p = Number(shell.getAttribute("data-pdf-page"));
        const tl = shell.querySelector(".sip-pdf-text-layer");
        if (p && tl) this.paintPdfHighlightsForPage(shell, p, tl);
      });
    }
  }

  syncVocabWords(words) {
    const clean = Array.from(
      new Set(
        (Array.isArray(words) ? words : [])
          .map((w) => String(w || "").trim().toLowerCase())
          .filter((w) => w.length >= 2 && w.length <= 36 && /^[a-z][a-z'\-\s]*$/i.test(w))
      )
    )
      .sort((a, b) => b.length - a.length)
      .slice(0, 120);
    this.vocabWords = clean;
    if (this.mode === "foliate" && this.foliateView?.renderer?.getContents) {
      for (const item of this.foliateView.renderer.getContents()) {
        if (item?.doc) this.paintVocabMarks(item.doc, item.index ?? 0);
      }
    }
  }

  paintVocabMarks(doc, _index) {
    if (!doc?.body) return;
    // Unwrap previous marks cleanly before repainting
    doc.querySelectorAll("span.sip-vocab-mark").forEach((el) => {
      const parent = el.parentNode;
      if (!parent) return;
      parent.replaceChild(doc.createTextNode(el.textContent || ""), el);
      parent.normalize();
    });
    if (!this.vocabWords.length) return;
    const escaped = this.vocabWords.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    let re;
    try {
      re = new RegExp(`\\b(${escaped.join("|")})\\b`, "gi");
    } catch {
      return;
    }
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        const tag = p.tagName;
        if (
          tag === "SCRIPT" ||
          tag === "STYLE" ||
          tag === "CODE" ||
          tag === "PRE" ||
          p.closest(".sip-vocab-mark,.sip-bilingual-zh,a")
        ) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) nodes.push(n);
    let marks = 0;
    for (const node of nodes) {
      if (marks >= 220) break;
      const text = node.nodeValue || "";
      re.lastIndex = 0;
      if (!re.test(text)) continue;
      re.lastIndex = 0;
      const frag = doc.createDocumentFragment();
      let lastIdx = 0;
      let m;
      while ((m = re.exec(text)) && marks < 220) {
        if (m.index > lastIdx) frag.appendChild(doc.createTextNode(text.slice(lastIdx, m.index)));
        const span = doc.createElement("span");
        span.className = "sip-vocab-mark";
        span.setAttribute("data-vocab-word", m[0].toLowerCase());
        span.textContent = m[0];
        frag.appendChild(span);
        lastIdx = m.index + m[0].length;
        marks += 1;
      }
      if (lastIdx < text.length) frag.appendChild(doc.createTextNode(text.slice(lastIdx)));
      node.parentNode?.replaceChild(frag, node);
    }
  }

  setBilingualMode(enabled) {
    this.bilingualEnabled = Boolean(enabled);
    if (this.mode !== "foliate" || !this.foliateView?.renderer?.getContents) return;
    for (const item of this.foliateView.renderer.getContents()) {
      const doc = item?.doc;
      if (!doc) continue;
      if (!this.bilingualEnabled) {
        doc.querySelectorAll(".sip-bilingual-zh").forEach((el) => el.remove());
      } else {
        this.requestBilingualForDoc(doc, item.index ?? 0);
      }
    }
  }

  requestBilingualForDoc(doc, index) {
    if (!doc?.body) return;
    const sectionKey = `sec:${index}`;
    const blocks = Array.from(doc.body.querySelectorAll("p, li, blockquote, h1, h2, h3, h4"));
    const paragraphs = [];
    let idx = 0;
    for (const el of blocks) {
      if (paragraphs.length >= 60) break;
      if (el.closest(".sip-bilingual-zh") || el.querySelector("p, blockquote")) continue;
      const text = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (text.length < 12 || text.length > 1800) continue;
      // Only translate foreign-language paragraphs (contain Latin words and < 35% CJK)
      const cjkCount = (text.match(/[\u4e00-\u9fff]/g) || []).length;
      if (!/[a-zA-Z]{3,}/.test(text) || cjkCount / text.length > 0.35) continue;
      el.setAttribute("data-sip-bi-idx", String(idx));
      paragraphs.push({ idx, text });
      idx += 1;
    }
    if (paragraphs.length > 0) {
      postToHost("bilingualRequest", { sectionKey, paragraphs });
    } else {
      postToHost("bilingualReady", { sectionKey, count: 0 });
    }
  }

  applyBilingualTranslations(sectionKey, translations) {
    if (!this.bilingualEnabled || !this.foliateView?.renderer?.getContents) return;
    const map = new Map();
    for (const item of translations || []) {
      if (item && typeof item.idx === "number" && item.zh) map.set(item.idx, String(item.zh));
    }
    if (!map.size) return;
    for (const content of this.foliateView.renderer.getContents()) {
      const idxKey = `sec:${content?.index ?? 0}`;
      if (sectionKey && idxKey !== sectionKey) continue;
      const doc = content?.doc;
      if (!doc?.body) continue;
      doc.querySelectorAll("[data-sip-bi-idx]").forEach((el) => {
        const idx = Number(el.getAttribute("data-sip-bi-idx"));
        const zh = map.get(idx);
        if (!zh) return;
        const next = el.nextElementSibling;
        if (next && next.classList.contains("sip-bilingual-zh") && next.getAttribute("data-sip-bi-for") === String(idx)) {
          next.textContent = zh;
          return;
        }
        const div = doc.createElement("div");
        div.className = "sip-bilingual-zh";
        div.setAttribute("data-sip-bi-for", String(idx));
        div.textContent = zh;
        el.insertAdjacentElement("afterend", div);
      });
    }
  }

  async searchBook(query, requestId) {
    const q = String(query || "").trim();
    if (!q) {
      postToHost("searchResults", { requestId, hits: [], done: true });
      return;
    }

    if (this.mode === "pdf" && this.pdfDoc) {
      const hits = [];
      const needle = q.toLowerCase();
      for (let p = 1; p <= this.pdfTotalPages && hits.length < 120; p++) {
        let text = this.pdfTextCache.get(p);
        if (text === undefined) {
          try {
            const page = await this.pdfDoc.getPage(p);
            const content = await page.getTextContent();
            text = pdfPageTextForAi(content.items);
            this.pdfTextCache.set(p, text);
          } catch {
            text = "";
          }
        }
        const lower = text.toLowerCase();
        let pos = lower.indexOf(needle);
        let countOnPage = 0;
        while (pos >= 0 && countOnPage < 3 && hits.length < 120) {
          const start = Math.max(0, pos - 36);
          const end = Math.min(text.length, pos + q.length + 54);
          hits.push({
            cfi: `pdf-page:${p}`,
            page: p,
            chapter: `第 ${p} 页`,
            excerpt: text.slice(start, end).replace(/\s+/g, " ").trim(),
          });
          pos = lower.indexOf(needle, pos + q.length);
          countOnPage++;
        }
      }
      this.pdfSearchHits = hits;
      postToHost("searchResults", { requestId, hits, done: true });
      return;
    }

    if (this.bookFormat === "legado") {
      // Never crawl all 3000+ remote sections during in-book search; host queries SQLite cache.
      postToHost("searchResults", { requestId, hits: [], done: true });
      return;
    }

    if (this.mode === "foliate" && this.foliateView) {
      const hits = [];
      try {
        for await (const res of this.foliateView.search({ query: q })) {
          if (res === "done") break;
          if (res?.subitems) {
            for (const sub of res.subitems) {
              if (hits.length >= 120) break;
              const excerpt = `${sub.excerpt?.pre || ""}${sub.excerpt?.match || ""}${sub.excerpt?.post || ""}`.replace(/\s+/g, " ").trim();
              hits.push({
                cfi: sub.cfi || "",
                page: 0,
                chapter: res.label || "",
                excerpt: excerpt || q,
              });
            }
          } else if (res?.cfi) {
            const excerpt = `${res.excerpt?.pre || ""}${res.excerpt?.match || ""}${res.excerpt?.post || ""}`.replace(/\s+/g, " ").trim();
            hits.push({ cfi: res.cfi, page: 0, chapter: res.label || "", excerpt: excerpt || q });
          }
          if (hits.length >= 120) break;
        }
      } catch (err) {
        console.warn("Foliate search error:", err);
      }
      this.foliateSearchHits = hits;
      postToHost("searchResults", { requestId, hits, done: true });
    }
  }

  async extractAiContext(mode = "auto", requestId) {
    if (this.mode === "pdf" && this.pdfDoc) {
      const targetBookId = this.bookId;
      if (mode === "page") {
        let text = this.pdfTextCache.get(this.pdfPage);
        if (text === undefined) {
          try {
            const page = await this.pdfDoc.getPage(this.pdfPage);
            const content = await page.getTextContent();
            text = pdfPageTextForAi(content.items);
            if (text.replace(/\s+/g, "").length < 12) {
              const ocr = await this.getPdfPageOcr(this.pdfPage, true);
              if (ocr?.text) text = ocr.text;
            }
            this.pdfTextCache.set(this.pdfPage, text);
          } catch {
            text = "";
          }
        }
        if (this.bookId !== targetBookId) return;
        postToHost("aiContextReady", {
          kind: "page",
          label: `当前页（第 ${this.pdfPage} 页）`,
          text: text || "",
          pageCount: 1,
          sourceChars: (text || "").length,
          truncated: false,
          cfi: `pdf-page:${this.pdfPage}`,
          page: this.pdfPage,
        });
        return;
      }
      // Full PDF extraction (chunked with event-loop yields + page.cleanup() to avoid main-thread stalls)
      const pages = [];
      const limit = Math.min(this.pdfTotalPages, 1200);
      for (let p = 1; p <= limit; p++) {
        if (this.bookId !== targetBookId || !this.pdfDoc) return;
        let text = this.pdfTextCache.get(p);
        if (text === undefined) {
          try {
            const page = await this.pdfDoc.getPage(p);
            const content = await page.getTextContent();
            text = pdfPageTextForAi(content.items);
            this.pdfTextCache.set(p, text);
            if (!this.pdfRenderedPages.has(p)) {
              try { page.cleanup?.(); } catch {}
            }
          } catch {
            text = "";
          }
        }
        if (text) pages.push({ page: p, text });
        if (p % 12 === 0) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      if (this.bookId !== targetBookId) return;
      const packed = packPdfDocumentContext(pages);
      postToHost("aiContextReady", {
        kind: packed.truncated ? "pdfFullTrimmed" : "pdfFull",
        label: packed.truncated
          ? `PDF 全文（已精简 · ${packed.pageCount} 页）`
          : `PDF 全文（${packed.pageCount} 页）`,
        text: packed.text,
        pageCount: packed.pageCount,
        sourceChars: packed.sourceChars,
        truncated: packed.truncated,
        cfi: `pdf-page:${this.pdfPage}`,
        page: this.pdfPage,
      });
      return;
    }

    if (this.mode === "foliate" && this.foliateView) {
      const contents = this.foliateView.renderer?.getContents?.() || [];
      const currentText = contents
        .map((c) => (c.doc?.body?.innerText || c.doc?.body?.textContent || "").replace(/\s+/g, " ").trim())
        .filter(Boolean)
        .join("\n\n");
      if (mode === "videoChapter") {
        // 超长章节保留开头、中段和结论，避免桥接载荷无上限。
        const text = currentText.length <= 240000 ? currentText : [0, 0.5, 1].map((part) => {
          const start = Math.round(part * (currentText.length - 80000));
          return currentText.slice(start, start + 80000).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
        }).join("\n[…原文中段省略…]\n");
        postToHost("videoChapterReady", { requestId, bookId: this.bookId, text });
        return;
      }
      const pageText = currentText.slice(0, 24000);
      const loc = this.foliateView.lastLocation || {};
      postToHost("aiContextReady", {
        kind: "page",
        label: loc.tocItem?.label ? `当前章 · ${loc.tocItem.label}` : "当前页",
        text: pageText,
        pageCount: 1,
        sourceChars: pageText.length,
        truncated: false,
        cfi: loc.cfi || "",
        page: (loc.index ?? 0) + 1,
      });
    }
  }

  async extractTtsItems(scope = "currentPage") {
    if (scope === "selection" && this.activeSelection?.text) {
      const items = splitSentences(this.activeSelection.text).map((text, idx) => ({
        id: `sel-${idx}`,
        text,
        cfi: this.activeSelection.cfi || "",
        page: this.activeSelection.page || 1,
      }));
      postToHost("ttsItemsReady", { scope, items, hasNext: false });
      return;
    }

    if (this.mode === "pdf" && this.pdfDoc) {
      let targetPage = scope === "nextSection" ? this.pdfPage + 1 : this.pdfPage;
      while (targetPage <= this.pdfTotalPages) {
        let text = this.pdfTextCache.get(targetPage);
        if (text === undefined) {
          const page = await this.pdfDoc.getPage(targetPage);
          const content = await page.getTextContent();
          text = pdfPageTextForAi(content.items);
          if (text.replace(/\s+/g, "").length < 12) {
            const ocr = await this.getPdfPageOcr(targetPage, true);
            if (ocr?.text) text = ocr.text;
          }
          this.pdfTextCache.set(targetPage, text);
        }
        const sentences = splitSentences(text);
        if (sentences.length) {
          if (scope === "nextSection") {
            this.pdfPage = targetPage;
            await this.navigate({ action: "gotoPage", target: targetPage });
          }
          postToHost("ttsItemsReady", {
            scope,
            page: targetPage,
            items: sentences.map((t, idx) => ({
              id: `pdf-${targetPage}-${idx}`,
              text: t,
              cfi: `pdf-page:${targetPage}`,
              page: targetPage,
            })),
            hasNext: targetPage < this.pdfTotalPages,
          });
          return;
        }
        targetPage++;
      }
      postToHost("ttsItemsReady", { scope, items: [], hasNext: false });
      return;
    }

    if (this.mode === "foliate" && this.foliateView) {
      if (scope === "nextSection") {
        try {
          const curIdx = this.foliateView.lastLocation?.index ?? 0;
          const total = this.foliateView.book?.sections?.length ?? 0;
          if (curIdx + 1 >= total) {
            postToHost("ttsItemsReady", { scope, items: [], hasNext: false });
            return;
          }
          await this.foliateView.goTo(curIdx + 1);
        } catch {
          postToHost("ttsItemsReady", { scope, items: [], hasNext: false });
          return;
        }
      }
      const contents = this.foliateView.renderer?.getContents?.() || [];
      const loc = this.foliateView.lastLocation || {};
      const curIdx = loc.index ?? 0;
      const total = this.foliateView.book?.sections?.length ?? 0;
      const items = this.extractSectionSentencesWithCfi(
        contents,
        curIdx,
        scope === "currentPage" ? loc.range : null
      );
      postToHost("ttsItemsReady", {
        scope,
        page: curIdx + 1,
        items,
        hasNext: curIdx + 1 < total,
      });
    }
  }

  extractSectionSentencesWithCfi(contents, fallbackIndex, visibleRange) {
    const out = [];
    const view = this.foliateView;
    const blockSel = "p,li,blockquote,h1,h2,h3,h4,h5,h6,dd,dt,td";
    const splitRe = /[^。！？.!?；;\n]+[。！？.!?；;”’"'」』）)]*/gu;

    for (const content of contents) {
      const doc = content?.doc;
      if (!doc?.body) continue;
      const secIndex = Number.isInteger(content.index) ? content.index : fallbackIndex;
      let blocks = Array.from(doc.body.querySelectorAll(blockSel)).filter(
        (el) => !el.querySelector(blockSel) && (el.textContent || "").trim().length > 0
      );
      if (!blocks.length) blocks = [doc.body];

      for (const block of blocks) {
        // Build flat text map across text nodes inside this block
        const walker = doc.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        const nodes = [];
        let fullText = "";
        let n = walker.nextNode();
        while (n) {
          const val = n.nodeValue || "";
          if (val.length > 0) {
            nodes.push({ node: n, start: fullText.length, end: fullText.length + val.length });
            fullText += val;
          }
          n = walker.nextNode();
        }
        if (!fullText.trim()) continue;

        const findPos = (offset) => {
          for (const entry of nodes) {
            if (offset >= entry.start && offset <= entry.end) {
              return { node: entry.node, offset: offset - entry.start };
            }
          }
          const last = nodes[nodes.length - 1];
          return last ? { node: last.node, offset: last.end - last.start } : null;
        };

        const rawSegments = [];
        let match;
        splitRe.lastIndex = 0;
        while ((match = splitRe.exec(fullText)) !== null) {
          const segText = match[0].replace(/\s+/g, " ").trim();
          if (!segText) continue;
          rawSegments.push({
            text: segText,
            start: match.index,
            end: match.index + match[0].length,
          });
        }
        if (!rawSegments.length) {
          rawSegments.push({ text: fullText.replace(/\s+/g, " ").trim(), start: 0, end: fullText.length });
        }

        // Merge very short consecutive fragments inside the same block for smoother speech
        const merged = [];
        for (const seg of rawSegments) {
          const prev = merged[merged.length - 1];
          if (prev && prev.text.length + seg.text.length < 130 && prev.text.length < 48) {
            prev.text = `${prev.text} ${seg.text}`;
            prev.end = seg.end;
          } else {
            merged.push({ ...seg });
          }
        }

        for (const seg of merged) {
          const sPos = findPos(seg.start);
          const ePos = findPos(seg.end);
          let cfi = "";
          let skipBeforeVisible = false;
          if (sPos && ePos) {
            try {
              const range = doc.createRange();
              range.setStart(sPos.node, sPos.offset);
              range.setEnd(ePos.node, ePos.offset);
              if (visibleRange && visibleRange.startContainer?.ownerDocument === doc) {
                // Skip sentences that ended strictly before the currently visible page start
                if (range.compareBoundaryPoints(Range.END_TO_START, visibleRange) < 0) {
                  skipBeforeVisible = true;
                }
              }
              if (!skipBeforeVisible && view?.getCFI) {
                cfi = view.getCFI(secIndex, range) || "";
              }
            } catch {}
          }
          if (skipBeforeVisible) continue;
          out.push({
            id: `sec-${secIndex}-${out.length}`,
            text: seg.text,
            cfi,
            page: secIndex + 1,
          });
        }
      }
    }

    // Fallback if visibleRange filtering excluded everything (e.g. end of chapter)
    if (!out.length && visibleRange) {
      return this.extractSectionSentencesWithCfi(contents, fallbackIndex, null);
    }
    return out;
  }

  async getPdfPageOcr(pageNum, prefetchNext = true) {
    if (!this.bookId || !pageNum) return null;
    if (this.pdfOcrCache.has(pageNum)) {
      const cached = this.pdfOcrCache.get(pageNum);
      if (prefetchNext && pageNum < this.pdfTotalPages && !this.pdfOcrCache.has(pageNum + 1)) {
        void fetch(`/ocr?bookId=${encodeURIComponent(this.bookId)}&page=${pageNum + 1}&prefetch=0`).catch(() => {});
      }
      return cached;
    }
    try {
      const resp = await fetch(
        `/ocr?bookId=${encodeURIComponent(this.bookId)}&page=${pageNum}&prefetch=${prefetchNext ? 1 : 0}`
      );
      if (!resp.ok) return null;
      const data = await resp.json();
      if (data && data.supported !== false) {
        this.pdfOcrCache.set(pageNum, data);
      }
      return data;
    } catch {
      return null;
    }
  }

  syncTtsSpotlightClasses(enabled) {
    for (const c of this.foliateView?.renderer?.getContents?.() || []) {
      const doc = c?.doc;
      if (!doc?.body) continue;
      doc.querySelectorAll(".sip-tts-host").forEach((el) => el.classList.remove("sip-tts-host"));
      if (enabled && this.activeTtsRange && this.activeTtsDoc === doc) {
        doc.body.classList.add("sip-tts-spotlight");
        const startEl = this.activeTtsRange.startContainer?.nodeType === 1
          ? this.activeTtsRange.startContainer
          : this.activeTtsRange.startContainer?.parentElement;
        const host = startEl?.closest?.("p,li,blockquote,h1,h2,h3,h4,h5,h6,dd,dt") || startEl;
        if (host) host.classList.add("sip-tts-host");
      } else {
        doc.body.classList.remove("sip-tts-spotlight");
      }
    }
  }

  setTtsSpotlight(enabled) {
    this.appearance.ttsSpotlight = Boolean(enabled);
    this.syncTtsSpotlightClasses(this.appearance.ttsSpotlight);
  }

  handleTtsProgress(progress) {
    const ratio = Number(progress);
    if (!Number.isFinite(ratio)) return;
    if (this.mode === "foliate" && this.foliateView && this.activeTtsRange && !this.ttsTurnedForSentence) {
      if (this.appearance.readMode === "paginated") {
        try {
          const rects = Array.from(this.activeTtsRange.getClientRects()).filter((r) => r.width >= 1 && r.height >= 1);
          const win = this.activeTtsDoc?.defaultView;
          const pw = win?.innerWidth || window.innerWidth;
          if (rects.length > 1 && pw > 0) {
            const firstPageW = rects.filter((r) => r.left >= 0 && r.left < pw).reduce((s, r) => s + r.width, 0);
            const totalW = rects.reduce((s, r) => s + r.width, 0);
            const spansBeyond = rects.some((r) => r.right > pw + 6);
            if (spansBeyond && totalW > 0 && firstPageW > 0) {
              const threshold = Math.min(0.9, Math.max(0.15, firstPageW / totalW));
              if (ratio >= threshold) {
                this.ttsTurnedForSentence = true;
                this.ttsNavigating = true;
                void this.foliateView.next?.();
                setTimeout(() => { this.ttsNavigating = false; }, 160);
              }
            }
          }
        } catch {}
      }
    } else if (this.mode === "pdf" && this.activeTtsSentence && this.activeTtsPage) {
      const shell = document.querySelector(`.sip-pdf-page-shell[data-pdf-page="${this.activeTtsPage}"]`);
      const textLayer = shell?.querySelector(".sip-pdf-text-layer");
      const ocr = this.pdfOcrCache.get(this.activeTtsPage);
      if (shell && (!textLayer || !textLayer.querySelector("span")) && ocr?.lines?.length) {
        this.paintPdfOcrTtsBoxes(shell, this.activeTtsSentence, ocr.lines, ratio);
      }
    }
  }

  paintPdfOcrTtsBoxes(shell, sentence, lines, progressRatio = 0) {
    shell.querySelector(".sip-pdf-tts-layer")?.remove();
    const w = shell.clientWidth || 1;
    const h = shell.clientHeight || 1;
    const rects = matchingOcrLineRects(sentence, lines, w, h, progressRatio);
    if (!rects.length) return null;
    const layer = document.createElement("div");
    layer.className = "sip-pdf-tts-layer";
    let firstBox = null;
    for (const r of rects) {
      const box = document.createElement("div");
      box.className = "sip-pdf-tts-rect";
      box.style.left = `${Math.round(r.left)}px`;
      box.style.top = `${Math.round(r.top)}px`;
      box.style.width = `${Math.round(r.width)}px`;
      box.style.height = `${Math.round(r.height)}px`;
      layer.appendChild(box);
      if (!firstBox) firstBox = box;
    }
    shell.appendChild(layer);
    return firstBox;
  }

  clearTtsHighlight() {
    if (this.mode === "foliate" && this.foliateView && this.activeTtsCfi) {
      try {
        this.foliateView.deleteAnnotation?.({ value: this.activeTtsCfi });
      } catch {}
      this.activeTtsCfi = null;
    }
    this.activeTtsDoc = null;
    this.activeTtsRange = null;
    this.activeTtsSentence = "";
    this.activeTtsPage = 0;
    this.ttsTurnedForSentence = false;
    this.syncTtsSpotlightClasses(false);
    document.querySelectorAll(".sip-pdf-tts-layer").forEach((el) => el.remove());
  }

  async controlMediaOverlay(action, msg = {}) {
    const mo = this.foliateView?.mediaOverlay;
    if (!mo) {
      postToHost("mediaOverlayState", { available: false, playing: false, rate: this.mediaOverlayRate });
      return;
    }
    try {
      if (action === "rate") {
        const r = Math.max(0.5, Math.min(2.5, Number(msg.rate) || 1.0));
        this.mediaOverlayRate = r;
        mo.setRate?.(r);
      } else if (action === "start") {
        if (msg.rate) {
          this.mediaOverlayRate = Math.max(0.5, Math.min(2.5, Number(msg.rate) || 1.0));
          mo.setRate?.(this.mediaOverlayRate);
        }
        await this.foliateView.startMediaOverlay();
        this.mediaOverlayPlaying = true;
      } else if (action === "pause") {
        mo.pause?.();
        this.mediaOverlayPlaying = false;
      } else if (action === "resume") {
        mo.resume?.();
        this.mediaOverlayPlaying = true;
      } else if (action === "stop") {
        mo.stop?.();
        this.mediaOverlayPlaying = false;
      } else if (action === "prev") {
        mo.prev?.();
        this.mediaOverlayPlaying = true;
      } else if (action === "next") {
        mo.next?.();
        this.mediaOverlayPlaying = true;
      }
      postToHost("mediaOverlayState", {
        available: true,
        playing: this.mediaOverlayPlaying,
        rate: this.mediaOverlayRate,
      });
    } catch (err) {
      this.mediaOverlayPlaying = false;
      postToHost("mediaOverlayState", {
        available: true,
        playing: false,
        rate: this.mediaOverlayRate,
        error: err?.message || String(err),
      });
    }
  }

  async highlightTtsSentence(cmd) {
    this.clearTtsHighlight();
    const follow = cmd.follow !== false;
    if (typeof cmd.spotlight === "boolean") {
      this.appearance.ttsSpotlight = cmd.spotlight;
    }
    this.activeTtsSentence = String(cmd.text || "");
    this.activeTtsPage = Number(cmd.page || this.pdfPage || 0);
    this.ttsTurnedForSentence = false;

    if (this.mode === "foliate" && this.foliateView) {
      const cfi = String(cmd.cfi || "");
      if (!cfi) return;
      this.activeTtsCfi = cfi;
      if (follow) {
        this.ttsNavigating = true;
        try {
          await this.foliateView.goTo(cfi);
        } catch {}
        setTimeout(() => {
          this.ttsNavigating = false;
        }, 120);
      }
      try {
        await this.foliateView.addAnnotation({ value: cfi, isTts: true });
        const nav = await this.foliateView.resolveNavigation?.(cfi);
        if (nav) {
          const hit = (this.foliateView.renderer?.getContents?.() || []).find((c) => c.index === nav.index);
          if (hit?.doc) {
            this.activeTtsDoc = hit.doc;
            this.activeTtsRange = typeof nav.anchor === "function" ? nav.anchor(hit.doc) : nav.anchor;
          }
        }
      } catch {}
      this.syncTtsSpotlightClasses(Boolean(this.appearance.ttsSpotlight));
      return;
    }

    if (this.mode === "pdf") {
      const pageNum = Number(cmd.page || this.pdfPage);
      const needle = String(cmd.text || "").replace(/\s+/g, "").slice(0, 32).toLowerCase();
      if (follow && pageNum && pageNum !== this.pdfPage) {
        this.pdfPage = pageNum;
        await this.navigate({ action: "gotoPage", target: pageNum });
      }
      const shell = document.querySelector(`.sip-pdf-page-shell[data-pdf-page="${pageNum}"]`);
      const textLayer = shell?.querySelector(".sip-pdf-text-layer");
      if (!shell || !needle) return;
      const shellRect = shell.getBoundingClientRect();
      const layer = document.createElement("div");
      layer.className = "sip-pdf-tts-layer";
      let firstBox = null;
      if (textLayer) {
        for (const span of textLayer.querySelectorAll("span")) {
          const st = (span.textContent || "").replace(/\s+/g, "").toLowerCase();
          if (st.length < 2) continue;
          if (needle.includes(st) || st.includes(needle.slice(0, 10))) {
            const sr = span.getBoundingClientRect();
            if (sr.width < 2 || sr.height < 2) continue;
            const box = document.createElement("div");
            box.className = "sip-pdf-tts-rect";
            box.style.left = `${sr.left - shellRect.left}px`;
            box.style.top = `${sr.top - shellRect.top}px`;
            box.style.width = `${sr.width}px`;
            box.style.height = `${sr.height}px`;
            layer.appendChild(box);
            if (!firstBox) firstBox = box;
          }
        }
      }
      if (firstBox) {
        shell.appendChild(layer);
      } else {
        const ocr = this.pdfOcrCache.get(pageNum) || (await this.getPdfPageOcr(pageNum, false));
        if (ocr?.lines?.length) {
          firstBox = this.paintPdfOcrTtsBoxes(shell, cmd.text, ocr.lines, 0);
        }
      }
      if (follow && firstBox) {
        firstBox.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  }

  handleMessage(raw) {
    let msg;
    try {
      msg = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch {
      return;
    }
    if (!msg || !msg.type) return;
    switch (msg.type) {
      case "openBook":
        void this.openBook(msg);
        break;
      case "navigate":
        void this.navigate(msg);
        break;
      case "setAppearance":
        void this.setAppearance(msg.appearance || msg);
        break;
      case "setPdfZoom":
        void this.setPdfZoom(msg.zoom);
        break;
      case "flashPdfQuote":
        void this.flashPdfQuote(msg.page, msg.quote);
        break;
      case "exportAnnotatedPdf":
        void this.exportAnnotatedPdf(msg.requestId || "");
        break;
      case "setPdfViewMode":
        void this.pdfFourView?.setViewMode(msg.mode || "original").then(() => {
          if (msg.mode === "split" || msg.mode === "original") {
            void this.renderPdfLayout({ reuseShells: true });
          }
        });
        break;
      case "applyPdfBlockTranslations":
        this.pdfFourView?.applyTranslations(msg.items || []);
        break;
      case "translatePdfPage":
        this.pdfFourView?.requestTranslatePage(Number(msg.page) || this.pdfPage, Boolean(msg.force));
        break;
      case "setPdfGlossary":
        this.pdfFourView?.setGlossary(msg.entries || []);
        break;
      case "setPdfSmartCandidates":
        this.setPdfSmartCandidates(msg.candidates || []);
        break;
      case "openPdfPageLightbox":
        void this.openPdfPageLightbox(msg.page, msg.rect || null);
        break;
      case "setPdfMarkupConfig":
        this.pdfMarkup?.setConfig(msg);
        break;
      case "loadPdfMarkup":
        this.pdfMarkup?.loadState(msg);
        break;
      case "pdfMarkupUndo":
        this.pdfMarkup?.undo();
        break;
      case "pdfMarkupRedo":
        this.pdfMarkup?.redo();
        break;
      case "capturePdfFullPage":
        void this.captureFullPdfPageSelection(Number(msg.page) || this.pdfPage);
        break;
      case "syncHighlights":
        this.syncHighlights(msg.items || []);
        break;
      case "syncVocabWords":
        this.syncVocabWords(msg.words || []);
        break;
      case "setBilingualMode":
        this.setBilingualMode(Boolean(msg.enabled));
        break;
      case "applyBilingualTranslations":
        this.applyBilingualTranslations(msg.sectionKey, msg.translations || []);
        break;
      case "search":
        void this.searchBook(msg.query, msg.requestId);
        break;
      case "reloadCurrentSection":
        if (this.foliateTextBook?.invalidateChapter && this.foliateView) {
          const idx = Number(msg.chapterIdx ?? 0);
          this.foliateTextBook.invalidateChapter(idx);
          void this.foliateView.goTo(idx);
        }
        break;
      case "searchClear":
        this.foliateView?.clearSearch?.();
        break;
      case "extractAiContext":
        void this.extractAiContext(msg.mode || "auto", msg.requestId);
        break;
      case "ttsExtract":
        void this.extractTtsItems(msg.scope || "currentPage");
        break;
      case "ttsHighlight":
        void this.highlightTtsSentence(msg);
        break;
      case "ttsProgress":
        this.handleTtsProgress(msg.progress);
        break;
      case "setTtsSpotlight":
        this.setTtsSpotlight(msg.enabled);
        break;
      case "ttsClear":
        this.clearTtsHighlight();
        break;
      case "mediaOverlayStart":
        void this.controlMediaOverlay("start", msg);
        break;
      case "mediaOverlayPause":
        void this.controlMediaOverlay("pause", msg);
        break;
      case "mediaOverlayResume":
        void this.controlMediaOverlay("resume", msg);
        break;
      case "mediaOverlayStop":
        void this.controlMediaOverlay("stop", msg);
        break;
      case "mediaOverlayPrev":
        void this.controlMediaOverlay("prev", msg);
        break;
      case "mediaOverlayNext":
        void this.controlMediaOverlay("next", msg);
        break;
      case "mediaOverlaySetRate":
        void this.controlMediaOverlay("rate", msg);
        break;
      case "clearSelection":
        window.getSelection()?.removeAllRanges?.();
        for (const c of this.foliateView?.renderer?.getContents?.() || []) {
          c.doc?.getSelection?.()?.removeAllRanges?.();
        }
        this.activeSelection = null;
        break;
    }
  }
}

const controller = new SipBookController();
window.__sipBookController = controller;

// Receive commands from NSH WebViewRef.postMessage(json)
window.addEventListener("message", (event) => {
  controller.handleMessage(event.data);
});

// Global keyboard shortcuts (PDF zoom & universal EPUB/PDF/Text page turn)
window.addEventListener("keydown", (e) => {
  controller.handleKeydown(e, document);
});

// Notify host that canvas engine is ready
postToHost("ready", { version: "1.0.0" });
