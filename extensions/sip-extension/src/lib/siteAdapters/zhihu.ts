/**
 * [INPUT]: 知乎专栏 / 回答页 URL 与 Document。
 * [OUTPUT]: 剥离「知乎直答」注入链与赞同数/互动按钮，清理作者 [[...]]，保留 LaTeX 公式、懒加载原图与单行卡片链接。
 * [POS]: 知乎站点适配器，不改动原网页 DOM。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { SiteClipAdapter, SiteClipResult } from "./index.ts";

const ZHIHU_HOSTS = new Set(["zhuanlan.zhihu.com", "www.zhihu.com", "zhihu.com"]);

const VOTE_LINE_RE = /^\d[\d,.\s万]*人赞同了该(?:文章|回答)$/;

function cleanZhihuTitle(rawTitle: string): string {
  return (rawTitle || "").replace(/\s*-\s*知乎\s*$/i, "").replace(/\s+/g, " ").trim();
}

function cleanZhihuAuthor(raw: string): string {
  return (raw || "")
    .replace(/^\s*\[\[\s*/, "")
    .replace(/\s*\]\]\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function resolveHttpUrl(raw: string, baseUrl: string): string | null {
  const s = (raw || "").trim();
  if (!s || s.startsWith("data:") || s.startsWith("blob:")) return null;
  try {
    const u = new URL(s, baseUrl);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

function findZhihuRoot(doc: Document, url: string): HTMLElement | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (host === "zhuanlan.zhihu.com") {
      return (
        doc.querySelector<HTMLElement>(".Post-RichTextContainer") ??
        doc.querySelector<HTMLElement>(".Post-RichText") ??
        doc.querySelector<HTMLElement>("article.Post-Main")
      );
    }
    const answerMatch = u.pathname.match(/\/answer\/(\d+)/);
    if (answerMatch) {
      const aid = answerMatch[1]!;
      const items = Array.from(doc.querySelectorAll<HTMLElement>(".AnswerItem"));
      for (const item of items) {
        const zop = item.getAttribute("data-zop") || "";
        const hasLink = !!item.querySelector(`a[href*="/answer/${aid}"]`);
        if (zop.includes(aid) || hasLink) {
          return item.querySelector<HTMLElement>(".RichContent-inner") ?? item;
        }
      }
    }
    return (
      doc.querySelector<HTMLElement>(".QuestionAnswer-content .RichContent-inner") ??
      doc.querySelector<HTMLElement>(".AnswerItem .RichContent-inner") ??
      doc.querySelector<HTMLElement>(".Post-RichTextContainer") ??
      doc.querySelector<HTMLElement>(".Post-RichText")
    );
  } catch {
    return null;
  }
}

function normalizeZhihuDate(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const m = raw.match(/(\d{4}-\d{2}-\d{2})/);
  return m?.[1];
}

function transformZhihuContent(clone: HTMLElement, doc: Document, baseUrl: string): void {
  // 1. 移除扩展浮层与知乎交互噪声
  clone
    .querySelectorAll(
      [
        ".sip-ext-tr",
        ".sip-ext-root",
        ".sip-ext-gloss",
        "script",
        "style",
        "noscript",
        "button",
        ".Voters",
        ".ContentItem-actions",
        ".Reward",
        ".Post-topicsAndReviewer",
        ".RichContent-actions",
        ".BottomActions",
        ".Catalog",
        "[hidden]",
        "[aria-hidden='true']",
      ].join(","),
    )
    .forEach((el) => el.remove());

  clone.querySelectorAll(".sip-ext-orig").forEach((wrap) => {
    while (wrap.firstChild) wrap.parentNode?.insertBefore(wrap.firstChild, wrap);
    wrap.remove();
  });

  // 移除纯“N 人赞同了该文章/回答”行
  for (const el of Array.from(clone.querySelectorAll("p, div, span"))) {
    if (!el.parentElement || el === clone) continue;
    if (el.querySelector("img, pre, a")) continue;
    const t = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    if (t && VOTE_LINE_RE.test(t)) el.remove();
  }

  // 2. 解开「知乎直答」搜索注入链，还原纯文本
  for (const a of Array.from(
    clone.querySelectorAll('a[href*="zhida.zhihu.com/search"], a.RichContent-EntityWord'),
  )) {
    a.querySelectorAll("svg, .SearchIcon, span[class*='SearchIcon']").forEach((n) => n.remove());
    const text = (a.textContent ?? "").replace(/\s+/g, " ").trim();
    a.replaceWith(doc.createTextNode(text));
  }

  // 3. 保留 LaTeX 公式
  for (const el of Array.from(clone.querySelectorAll("span.ztext-math[data-tex], img.ztext-math[data-formula]"))) {
    const tex = (el.getAttribute("data-tex") || el.getAttribute("data-formula") || "").trim();
    if (!tex) continue;
    const code = doc.createElement("code");
    code.textContent = tex;
    el.replaceWith(code);
  }

  // 4. 水合懒加载高清图
  for (const img of Array.from(clone.querySelectorAll("img"))) {
    const candidate =
      img.getAttribute("data-original") ||
      img.getAttribute("data-actualsrc") ||
      img.getAttribute("data-src") ||
      img.getAttribute("src") ||
      "";
    const resolved = resolveHttpUrl(candidate, baseUrl);
    if (!resolved || candidate.startsWith("data:image/svg+xml")) {
      img.remove();
      continue;
    }
    img.setAttribute("src", resolved);
    img.removeAttribute("data-original");
    img.removeAttribute("data-actualsrc");
    img.removeAttribute("data-src");
  }

  // 5. 移除代码块行号列
  clone.querySelectorAll("td.gutter, .ln").forEach((el) => el.remove());

  // 6. 拍平 LinkCard 避免多行 div 进入 <a> 变成 &#10;
  for (const card of Array.from(clone.querySelectorAll<HTMLAnchorElement>("a.LinkCard"))) {
    const rawHref = card.getAttribute("href")?.trim() ?? "";
    const href = resolveHttpUrl(rawHref, baseUrl) ?? rawHref;
    const titleEl = card.querySelector(".LinkCard-title");
    const label = ((titleEl?.textContent ?? card.textContent) || href)
      .replace(/\s+/g, " ")
      .trim();
    const out = doc.createElement("a");
    out.setAttribute("href", href);
    out.textContent = label;
    card.replaceWith(out);
  }
}

export const zhihuAdapter: SiteClipAdapter = {
  id: "zhihu",
  match(url: string): boolean {
    try {
      return ZHIHU_HOSTS.has(new URL(url).hostname.toLowerCase());
    } catch {
      return false;
    }
  },
  cleanTitle: cleanZhihuTitle,
  readingRoot: findZhihuRoot,
  extractClip(doc: Document, url: string): SiteClipResult | null {
    const root = findZhihuRoot(doc, url);
    if (!root) return null;

    const clone = root.cloneNode(true) as HTMLElement;
    transformZhihuContent(clone, doc, url);

    const title =
      cleanZhihuTitle(
        doc.querySelector("h1.Post-Title, h1.QuestionHeader-title")?.textContent ?? "",
      ) || cleanZhihuTitle(doc.title) || url;

    const rawAuthor =
      doc.querySelector(".AuthorInfo-name")?.textContent ??
      doc.querySelector('meta[itemprop="name"]')?.getAttribute("content") ??
      "";
    const author = cleanZhihuAuthor(rawAuthor);

    const published =
      normalizeZhihuDate(doc.querySelector(".ContentItem-time")?.textContent ?? undefined) ??
      normalizeZhihuDate(doc.querySelector('meta[itemprop="datePublished"]')?.getAttribute("content") ?? undefined);

    return {
      title,
      author,
      published,
      siteName: "知乎",
      html: clone.innerHTML.trim(),
    };
  },
};
