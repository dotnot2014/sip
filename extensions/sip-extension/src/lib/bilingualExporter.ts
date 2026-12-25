/**
 * [INPUT]: 当前页正文和原文、译文节点。clipMetadata 核对文章署名和时间。
 * [OUTPUT]: 剪藏标记正文范围并附上首发信息。整页剪藏补全预格式代码。公式只保留一份表达式。伴读只读原文。双语朗读按段读取已完成的译文。打印与 EPUB 保留已完成的翻译。
 * [POS]: 统一正文提取，清理导航和扩展浮层，不改原页面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { clipMetadata } from "./clipMetadata.ts";
import { sendBgMessage } from "./storage.ts";
import type { EpubExportResponse } from "./types.ts";

const chrome = "script,style,noscript,nav,footer,form,iframe,.sip-ext-root,.sip-ext-gloss,[hidden],[aria-hidden='true']";

// 有多个 article 时，选区所在正文优先。没有选区时忽略推荐栏和短卡片。
function readingRoot(): HTMLElement {
  const selection = window.getSelection?.();
  const selected = selection?.anchorNode;
  const element = selected?.nodeType === 1 ? selected as Element : selected?.parentElement;
  const active = selected && !selection?.isCollapsed ? element?.closest("article") : null;
  if (active && !active.closest(chrome)) return active as HTMLElement;
  const main = document.querySelector<HTMLElement>("main,[role='main']");
  const articles = Array.from((main ?? document).querySelectorAll<HTMLElement>("article"))
    .filter(el => !el.closest(chrome + ",aside,nav") && !el.parentElement?.closest("article"));
  // 推荐卡片也可能使用 article。主标题和长段落在卡片外时优先主区。
  if (main && articles.length && main.querySelector("h1") &&
      !main.querySelector("h1")?.closest("article") &&
      Array.from(main.querySelectorAll("p")).some(p => !p.closest("article,nav,aside") && (p.textContent?.trim().length ?? 0) >= 80)) {
    return main;
  }
  if (articles.length === 1) return articles[0]!;
  // 一组同级短卡片构成目录。保留它们的共同容器。
  if (articles.length >= 4 && articles.every(el => {
    if (el.querySelector("h1,pre,table")) return false;
    const paragraphs = Array.from(el.querySelectorAll("p"));
    return paragraphs.reduce((n,p) => n + (p.textContent?.length ?? 0), 0) < 500;
  })) {
    let parent = articles[0]?.parentElement;
    while (parent && !articles.every(el => parent?.contains(el))) parent = parent.parentElement;
    if (parent && parent !== document.body) return parent;
  }
  const lead = articles.slice(0, 32).map(el => ({ el, size: el.textContent?.length ?? 0 }))
    .sort((a, b) => b.size - a.size)[0];
  return lead?.el ?? main ?? document.body;
}

// 顺序读取原文，达到上限即停。保留段落换行，避开浮层和已译副本。
export function extractReadingContext(limit = 14_000, includeTranslations = false): string {
  const root = readingRoot();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const ignore = chrome + ",aside,button,textarea,select" + (includeTranslations
    ? ",.sip-ext-tr[data-sip-loading],.sip-ext-tr[data-sip-error]"
    : ",.sip-ext-tr");
  const block = ".sip-ext-tr,p,li,div,blockquote,h1,h2,h3,h4,h5,h6,figcaption,tr,section,pre";
  let value = "";
  let previous: Element | null = null;
  for (let node = walker.nextNode(); node && value.length < limit; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest(ignore)) continue;
    const raw = node.nodeValue ?? "";
    if (!raw) continue;
    const paragraph = parent.closest(block);
    if (paragraph !== previous && value.length) value += "\n\n";
    previous = paragraph;
    if (value.length < limit) value += raw.slice(0, limit - value.length);
  }
  return value.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, limit);
}

function completeLinks(clone: HTMLElement): void {
  for (const el of Array.from(clone.querySelectorAll("a[href],img,video,source"))) {
    const attr = el.tagName === "A" ? "href" : "src";
    let path = el.getAttribute(attr)?.trim();
    if (el.tagName === "IMG" && (!path || path.startsWith("data:"))) {
      path = el.getAttribute("data-src") || el.getAttribute("data-original") || path;
    }
    if (!path || path.startsWith("#")) continue;
    try {
      const url = new URL(path, document.baseURI || location.href);
      if (url.protocol === "http:" || url.protocol === "https:") el.setAttribute(attr, url.href);
    } catch { /* 保留原有的非标准资源引用。 */ }
  }
}

export function buildCleanBilingualHtml(mode: "original" | "bilingual" = "bilingual"): {
  title: string;
  author: string;
  url: string;
  html: string;
  clipScope?: "article";
  published?: string;
} {
  const source = readingRoot();
  const clone = source.cloneNode(true) as HTMLElement;
  const discard = source.matches("article") ? chrome :
    mode === "original" ? chrome + ",aside" : chrome + ",header,aside";
  clone.querySelectorAll(discard).forEach((n) => n.remove());
  completeLinks(clone);
  const extra = mode === "original" ? ".sip-ext-tr" : ".sip-ext-tr[data-sip-loading],.sip-ext-tr[data-sip-error]";
  clone.querySelectorAll(extra).forEach((node) => node.remove());
  // 切换到仅译文时，仍从保存的真实节点复制原文及链接。
  clone.querySelectorAll("[data-sip-translated]").forEach((node) => {
    for (const attr of Array.from(node.attributes)) {
      if (attr.name.startsWith("data-sip-")) node.removeAttribute(attr.name);
    }
  });
  clone.querySelectorAll(".sip-ext-orig").forEach((wrap) => {
    while (wrap.firstChild) wrap.parentNode?.insertBefore(wrap.firstChild, wrap);
    wrap.remove();
  });
  if (mode === "original") {
    const metadata = clipMetadata(source);
    const directory = source !== document.body && !source.matches("article") &&
      source.querySelectorAll("article").length >= 4 && !source.querySelector("h1")?.textContent?.trim();
    const region = source.matches("main,[role='main']");
    const scoped = source.matches("article") || directory || (region &&
      (!!source.querySelector("h1,h2") || source.querySelectorAll("a[href]").length >= 10) &&
      !!source.querySelector("p"));
    if (scoped && !directory) {
      const noise = [
        ".breadcrumb", ".breadcrumbs", ".breadcrumb-root", ".post-extras .tags",
        ".fl-pre-footer-cta", ".wp-block-post-terms", ".post-info .thecategory",
        ".comments", "#comments", ".related-posts", ".sharedaddy", ".wp-block-post-comments-form",
        ".wp-block-jetpack-sharing-buttons", ".devsite-banner", ".devsite-article-meta",
        "devsite-toc", "devsite-bookmark", ".nocontent", "[role='navigation']",
      ].join(",");
      clone.querySelectorAll(noise).forEach(el => {
        if (!el.closest("pre,code")) el.remove();
      });
      if (region && source.querySelector("h1") && !source.querySelector("article h1")) {
        clone.querySelectorAll("article").forEach(el => {
          if ((el.textContent?.trim().length ?? 0) < 500) el.remove();
        });
      }
    }
    // MathML 的显示树和 TeX 注释是同一个公式。转换到 Markdown 前只留一份。
    for (const math of clone.querySelectorAll("math")) {
      if (math.closest("pre,code")) continue;
      const tex = math.querySelector('annotation[encoding="application/x-tex" i]')?.textContent?.trim();
      if (tex) {
        const code = document.createElement("code");
        code.textContent = tex;
        math.replaceWith(code);
      } else {
        math.querySelectorAll("annotation,annotation-xml").forEach(el => el.remove());
      }
    }
    // 旧页面缺少正文容器。整页转换器依赖 code 标签识别预格式文本。
    // 含链接或媒体的块保留原结构。已圈定的正文由桌面直接保留 pre。
    if (!scoped) {
      for (const pre of clone.querySelectorAll("pre")) {
        if (!pre.textContent?.trim() || pre.querySelector("code,a,img,video,audio,svg,math,br")) continue;
        const code = document.createElement("code");
        while (pre.firstChild) code.appendChild(pre.firstChild);
        pre.appendChild(code);
      }
    }
    // 高亮编辑器用 div 表示每一行。转换前恢复换行，避免 Markdown 插入多余空行。
    for (const code of clone.querySelectorAll("pre > code")) {
      const children = Array.from(code.children);
      if (children.length === code.childNodes.length && children.length && children.every(el => el.matches("div.cm-line"))) {
        code.textContent = children.map(el => el.textContent).join("\n");
      }
    }
    return {
      ...metadata, author: metadata.author ?? "", url: location.href,
      clipScope: scoped ? "article" : undefined, html: clone.innerHTML,
    };
  }
  const author =
    document.querySelector('meta[name="author"]')?.getAttribute("content") ??
    location.hostname;
  return {
    title: document.title || location.hostname,
    author,
    url: location.href,
    html: clone.innerHTML,
  };
}

export function openCleanPrintPdf(): void {
  const doc = buildCleanBilingualHtml();
  const win = window.open("", "_blank");
  if (!win) return;
  win.document.open();
  win.document.write(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${doc.title.replace(/</g, "&lt;")}</title>
  <style>
    body {
      max-width: 760px; margin: 36px auto; padding: 0 28px;
      color: #1f1a16; background: #fff;
      font-family: "LXGW WenKai", "Noto Serif SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, sans-serif;
      font-size: 14.5px; line-height: 1.75;
    }
    h1 { font-size: 24px; line-height: 1.35; margin-bottom: 6px; }
    .meta { font-size: 12px; color: #6e665d; margin-bottom: 24px; }
    .sip-ext-tr {
      display: block; margin-top: 5px; margin-bottom: 10px;
      padding: 6px 10px; border-radius: 8px;
      background: #f7f3ec; color: #2b241e; font-size: 0.95em;
    }
    img { max-width: 100%; height: auto; border-radius: 8px; }
    @media print { body { margin: 12px auto; } }
  </style>
</head>
<body>
  <h1>${doc.title.replace(/</g, "&lt;")}</h1>
  <div class="meta">${doc.author.replace(/</g, "&lt;")} · ${doc.url.replace(/</g, "&lt;")}</div>
  <div>${doc.html}</div>
  <script>setTimeout(() => window.print(), 300);</script>
</body>
</html>`);
  win.document.close();
}

export async function exportToSipEpub(): Promise<EpubExportResponse> {
  const doc = buildCleanBilingualHtml();
  return await sendBgMessage<EpubExportResponse>({
    type: "SIP_EXPORT_EPUB",
    title: doc.title,
    author: doc.author,
    url: doc.url,
    html: doc.html,
    addToBookshelf: true,
  });
}
