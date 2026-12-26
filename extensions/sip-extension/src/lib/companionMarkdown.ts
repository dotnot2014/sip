/**
 * [INPUT]: highlight.js 按声明语言着色。markdown-it 解析 GFM 表格、嵌套块与行内语法。AI 回答原始 Markdown 字符串（含可选 `<think>` 块与 `• ` 项目符号）。
 * [OUTPUT]: 安全转义后的 HTML，支持标题、加粗、斜体、删除线、行内代码、可复制围栏代码块、有序/无序及嵌套列表、无左竖线引用块、GFM 表格、安全外链与思考过程折叠。
 * [POS]: 侧栏与网页抽屉渲染 AI 回答的呈现工具。每个顶层块对应一个 DOM 节点。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import MarkdownIt from "markdown-it";
import hljs from "highlight.js/lib/core";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import python from "highlight.js/lib/languages/python";
import json from "highlight.js/lib/languages/json";
import bash from "highlight.js/lib/languages/bash";
import sql from "highlight.js/lib/languages/sql";

for (const [name, syntax] of Object.entries({javascript, typescript, python, json, bash, sql})) {
  hljs.registerLanguage(name, syntax);
}

function escapeHtml(raw: string): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function splitThinkContent(raw: string): { think: string; answer: string } {
  const text = String(raw ?? "");
  if (!/<think>/i.test(text)) return { think: "", answer: text.trim() };
  // 代码里的示例标签必须按原文显示，不能把后面的正文折叠掉。
  let marker = "";
  let inside = false;
  let think = "";
  let answer = "";
  for (const line of text.split(/(?<=\n)/)) {
    const fence = /^[ \t]*(`{3,}|~{3,})/.exec(line);
    if (fence || marker) {
      if (!marker) marker = fence![1];
      else if (fence?.[1].startsWith(marker) && !line.slice(fence[0].length).trim()) marker = "";
      if (inside) think += line;
      else answer += line;
      continue;
    }
    let ticks = "";
    for (const piece of line.split(/(`+|<\/?think>)/gi)) {
      if (piece.startsWith("`")) {
        if (!ticks || ticks === piece) ticks = ticks ? "" : piece;
      }
      if (!ticks && !inside && /^<think>$/i.test(piece)) { inside = true; continue; }
      if (!ticks && inside && /^<\/think>$/i.test(piece)) {
        inside = false;
        think = think.trimEnd() + "\n\n";
        answer += "\n\n";
        continue;
      }
      if (inside) think += piece;
      else answer += piece;
    }
  }
  return { think: think.trim(), answer: answer.trim() };
}

function normalizeBullets(raw: string): string {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^[ \t]*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const ch = marker[0] as "`" | "~";
      if (!fenceChar) {
        fenceChar = ch;
        fenceLen = marker.length;
      } else if (
        ch === fenceChar &&
        marker.length >= fenceLen &&
        /^[ \t]*$/.test(line.slice(fenceMatch[0].length))
      ) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    if (!fenceChar) {
      lines[i] = line.replace(/^([ \t]*)•[ \t]+(.*)$/, "$1- $2");
    }
  }
  return lines.join("\n");
}

// 仅输出排版标签。外部图片显示替代文字，阅读回答不请求第三方资源。
const md = new MarkdownIt({ html: false, breaks: true, linkify: false, maxNesting: 32 });
md.validateLink = url => /^https?:\/\//i.test(url);
md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  tokens[idx].attrSet("target", "_blank");
  tokens[idx].attrSet("rel", "noopener noreferrer");
  return self.renderToken(tokens, idx, options);
};
md.renderer.rules.image = (tokens, i) => escapeHtml(tokens[i].content || "图片");
md.renderer.rules.s_open = () => "<del>";
md.renderer.rules.s_close = () => "</del>";
md.renderer.rules.table_open = () => '<div class="cb-md-table-wrap" tabindex="0" role="region" aria-label="表格"><table>';
md.renderer.rules.table_close = () => "</table></div>";
md.renderer.rules.fence = md.renderer.rules.code_block = (tokens, i, _options, env) => {
  const token = tokens[i];
  const language = token.info.trim().split(/\s+/)[0]?.toLowerCase() || "code";
  const raw = token.content.replace(/\n$/, "");
  // 只给已完成的短代码着色，不在每次增量上反复执行语法分析。
  const code = !env?.streaming && raw.length <= 16000 && hljs.getLanguage(language)
    ? hljs.highlight(raw, {language, ignoreIllegals: true}).value
    : escapeHtml(raw);
  return `<div class="cb-md-codewrap"><div class="cb-md-codehead"><span>${escapeHtml(language)}</span><button type="button" class="cb-md-copy" data-wrap-code aria-pressed="true">换行</button><button type="button" class="cb-md-copy" data-copy-code="1">复制</button></div><pre tabindex="0"><code>${code}</code></pre></div>`;
};

export function stabilizeStreamingMarkdown(raw: string): string {
  const text = String(raw ?? "");
  if (!text) return "";
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^[ \t]*(`{3,}|~{3,})/);
    if (m) {
      const marker = m[1];
      const ch = marker[0] as "`" | "~";
      if (!fenceChar) {
        fenceChar = ch;
        fenceLen = marker.length;
      } else if (
        ch === fenceChar &&
        marker.length >= fenceLen &&
        /^[ \t]*$/.test(lines[i].slice(m[0].length))
      ) {
        fenceChar = null;
        fenceLen = 0;
      }
    }
  }
  // 未闭合的围栏交给解析器补齐。
  if (fenceChar) return lines.join("\n");

  const lastIdx = lines.length - 1;
  let tail = lines[lastIdx];

  // Unwrap incomplete trailing Markdown link `[label](https://...` so raw syntax never flashes
  tail = tail.replace(/\[([^\]\n]+)\]\([^)\n]*$/, "$1");

  // Auto-close dangling inline backtick
  const tickCount = (tail.match(/`/g) ?? []).length;
  if (tickCount % 2 === 1 && !tail.endsWith("`")) {
    tail += "`";
  } else {
    // Only auto-close bold/strikethrough outside code spans
    const stripped = tail.replace(/(`+)[^`\n]*?\1/g, "");
    const boldCount = (stripped.match(/\*\*/g) ?? []).length;
    if (boldCount % 2 === 1) {
      const lastOpen = stripped.lastIndexOf("**");
      if (lastOpen < stripped.length - 2) tail += "**";
    }
    const strikeCount = (stripped.match(/~~/g) ?? []).length;
    if (strikeCount % 2 === 1) {
      const lastOpen = stripped.lastIndexOf("~~");
      if (lastOpen < stripped.length - 2) tail += "~~";
    }
  }
  lines[lastIdx] = tail;
  return lines.join("\n");
}

function renderBlockList(markdown: string, streaming = false): string[] {
  const env = {streaming};
  const tokens = md.parse(normalizeBullets(markdown), env);
  const blocks: string[] = [];
  let start = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].level !== 0 || tokens[i].nesting === 1) continue;
    const html = md.renderer.render(tokens.slice(start, i + 1), md.options, env).trim();
    if (html) blocks.push(html);
    start = i + 1;
  }
  return blocks;
}

function renderBlocks(markdown: string): string {
  return renderBlockList(markdown).join("");
}

export function splitMarkdownBlocks(markdown: string, streaming = false): string[] {
  const { answer } = splitThinkContent(markdown);
  if (!answer) return [];
  const prepared = streaming ? stabilizeStreamingMarkdown(answer) : answer;
  return renderBlockList(prepared, streaming);
}

const STREAM_CARET_HTML = '<span class="cb-stream-caret" aria-hidden="true"></span>';

export function appendStreamingCaret(blockHtml: string): string {
  if (!blockHtml) return STREAM_CARET_HTML;
  const end = /(?:<\/(?:p|li|ul|ol|h[1-6]|blockquote)>\s*)+$/.exec(blockHtml);
  if (end) return blockHtml.slice(0, end.index) + STREAM_CARET_HTML + end[0];
  const tail = "</code></pre></div>";
  if (blockHtml.endsWith(tail)) return blockHtml.slice(0, -tail.length) + STREAM_CARET_HTML + tail;
  return `${blockHtml}${STREAM_CARET_HTML}`;
}

export function renderThinkBlockHtml(
  think: string,
  opts?: { active?: boolean; durationMs?: number; open?: boolean },
): string {
  const cleaned = think.trim();
  if (!cleaned) return "";
  const active = Boolean(opts?.active);
  const secs = typeof opts?.durationMs === "number" && opts.durationMs > 0
    ? `${(opts.durationMs / 1000).toFixed(1)}s`
    : "";
  const label = active
    ? `思考中${secs ? ` · ${secs}` : "…"}`
    : secs
      ? `已深度思考 ${secs}`
      : "思考过程";
  const labelHtml = active
    ? `<span class="cb-think-dot" aria-hidden="true"></span><span>${escapeHtml(label)}</span>`
    : escapeHtml(label);
  const cls = active ? "cb-think thinking" : "cb-think";
  const openAttr = opts?.open ? " open" : "";
  return `<details class="${cls}"${openAttr}><summary>${labelHtml}</summary><div class="cb-think-body">${renderBlocks(cleaned)}</div></details>`;
}

export function renderCompanionMarkdown(
  raw: string,
  opts?: {
    streaming?: boolean;
    thinking?: string;
    thinkingActive?: boolean;
    thinkDurationMs?: number;
    thinkOpen?: boolean;
  },
): string {
  const split = splitThinkContent(raw);
  const mergedThink = [opts?.thinking?.trim() || "", split.think].filter(Boolean).join("\n\n").trim();
  const thinkHtml = mergedThink
    ? renderThinkBlockHtml(mergedThink, {
        active: opts?.thinkingActive ?? (Boolean(opts?.streaming) && !split.answer),
        durationMs: opts?.thinkDurationMs,
        open: opts?.thinkOpen,
      })
    : "";
  const blocks = split.answer
    ? renderBlockList(opts?.streaming ? stabilizeStreamingMarkdown(split.answer) : split.answer, opts?.streaming)
    : [];
  if (opts?.streaming && blocks.length > 0) {
    blocks[blocks.length - 1] = appendStreamingCaret(blocks[blocks.length - 1]);
  }
  return `${thinkHtml}${blocks.join("")}`;
}
