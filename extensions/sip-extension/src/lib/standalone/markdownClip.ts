/**
 * [INPUT]: ClipDocument 与当前页面的本地/远端划线记录。
 * [OUTPUT]: 生成带 YAML frontmatter、正文 Markdown 与「划线与批注」附录的高质量 .md 文本及安全文件名。
 * [POS]: 未连接 Sip 时的独立剪藏出口，零外部依赖，兼容 Node 单测与双端浏览器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ClipDocument } from "../clipReceipt.ts";
import type { WebHighlightItem } from "../types.ts";

function escapeYaml(val: string): string {
  const clean = (val || "").replace(/\r?\n/g, " ").trim();
  if (!clean) return '""';
  return `"${clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function sanitizeMarkdownFilename(title: string): string {
  const base = (title || "sip-clip")
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, " ")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 72);
  return `${base || "sip-clip"}.md`;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    });
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, "")).replace(/[ \t]+/g, " ").trim();
}

/** 轻量无 DOM HTML → Markdown 转换器，同时适配浏览器与 Node 测试。 */
export function htmlToMarkdown(rawHtml: string): string {
  let s = rawHtml || "";
  if (!s.trim()) return "";

  // 移除无用标签块
  s = s.replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, "");

  // 保护代码块
  const codeBlocks: string[] = [];
  s = s.replace(/<pre\b[^>]*>\s*(?:<code\b([^>]*)>)?([\s\S]*?)(?:<\/code>)?\s*<\/pre>/gi, (_m, attrs = "", body = "") => {
    const langMatch = String(attrs).match(/language-([a-z0-9_+-]+)/i);
    const lang = langMatch ? langMatch[1] : "";
    const code = decodeHtmlEntities(String(body).replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""));
    const token = `\u0000CODE${codeBlocks.length}\u0000`;
    codeBlocks.push(`\n\`\`\`${lang}\n${code.replace(/\n+$/, "")}\n\`\`\`\n`);
    return token;
  });

  // 图片
  s = s.replace(/<img\b([^>]*)>/gi, (_m, attrs = "") => {
    const src = String(attrs).match(/\bsrc=["']([^"']+)["']/i)?.[1] ?? "";
    const alt = String(attrs).match(/\balt=["']([^"']*)["']/i)?.[1] ?? "";
    if (!src) return "";
    return `\n![${decodeHtmlEntities(alt).replace(/\]/g, "")}](${src})\n`;
  });

  // 链接
  s = s.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href = "", body = "") => {
    const text = stripTags(String(body));
    return text ? `[${text}](${href})` : href;
  });

  // 标题
  for (let level = 1; level <= 6; level++) {
    const re = new RegExp(`<h${level}\\b[^>]*>([\\s\\S]*?)<\\/h${level}>`, "gi");
    s = s.replace(re, (_m, body = "") => `\n\n${"#".repeat(level)} ${stripTags(String(body))}\n\n`);
  }

  // 行内格式
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, body = "") => `\`${decodeHtmlEntities(String(body).replace(/<[^>]+>/g, ""))}\``);
  s = s.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_m, body = "") => {
    const t = stripTags(String(body));
    return t ? `**${t}**` : "";
  });
  s = s.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_m, body = "") => {
    const t = stripTags(String(body));
    return t ? `*${t}*` : "";
  });

  // 引用、列表与段落
  s = s.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, body = "") => {
    const lines = stripTags(String(body)).split(/\n+/).filter(Boolean);
    return lines.length ? `\n\n${lines.map((l) => `> ${l}`).join("\n")}\n\n` : "";
  });
  s = s.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, body = "") => `\n- ${stripTags(String(body))}`);
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/(?:p|div|section|article|tr|figcaption|ul|ol)>/gi, "\n\n");
  s = s.replace(/<[^>]+>/g, "");
  s = decodeHtmlEntities(s);

  // 还原代码块
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => codeBlocks[Number(idx)] ?? "");

  return s
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function clipDocumentToMarkdown(
  doc: ClipDocument,
  highlights: WebHighlightItem[] = [],
  clippedAtIso = new Date().toISOString(),
): string {
  const title = (doc.title || doc.url || "Untitled").trim();
  const frontmatter = [
    "---",
    `title: ${escapeYaml(title)}`,
    `source: ${escapeYaml(doc.url)}`,
    ...(doc.author ? [`author: ${escapeYaml(doc.author)}`] : []),
    ...(doc.siteName ? [`site: ${escapeYaml(doc.siteName)}`] : []),
    ...(doc.published ? [`published: ${escapeYaml(doc.published)}`] : []),
    `clipped_at: ${escapeYaml(clippedAtIso)}`,
    "clipped_by: sip-extension",
    "---",
  ].join("\n");

  const body = doc.markdown?.trim()
    ? doc.markdown.trim()
    : htmlToMarkdown(doc.html || "");

  const parts = [frontmatter, "", `# ${title}`, "", body];

  const validHighlights = highlights.filter((h) => h.quoteOrig?.trim());
  if (validHighlights.length > 0) {
    parts.push("", "---", "", "## 划线与批注");
    for (const h of validHighlights) {
      parts.push("", `> ${h.quoteOrig.trim().replace(/\n+/g, "\n> ")}`);
      if (h.quoteZh?.trim()) {
        parts.push("", `译文：${h.quoteZh.trim()}`);
      }
      if (h.note?.trim()) {
        parts.push("", `批注：${h.note.trim()}`);
      }
    }
  }

  return parts.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}
