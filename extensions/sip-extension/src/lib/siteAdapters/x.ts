/**
 * [INPUT]: X / Twitter 状态页 URL 与 Document。
 * [OUTPUT]: 定位主帖并提取同作者连续自回复（Thread），剥离评论区、头像、互动栏、回复框、未读数标题及短链包裹。
 * [POS]: 站点适配器之一，供阅读伴读与原文剪藏共用，不改动原网页 DOM。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { SiteClipAdapter, SiteClipResult, XThreadReply } from "./index.ts";

const X_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
]);

const RESERVED_HANDLES = new Set([
  "i",
  "web",
  "home",
  "explore",
  "search",
  "notifications",
  "messages",
  "settings",
  "compose",
  "intent",
  "tos",
  "privacy",
]);

const MAX_THREAD_REPLIES = 20;

export function parseXStatusUrl(rawUrl: string): { handle?: string; tweetId: string } | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!X_HOSTS.has(u.hostname.toLowerCase())) return null;
  const webMatch = u.pathname.match(/^\/i\/web\/status\/(\d+)(?:\/|$)/);
  if (webMatch) return { tweetId: webMatch[1]! };
  const match = u.pathname.match(/^\/([^/]+)\/status\/(\d+)(?:\/|$)/);
  if (!match) return null;
  const seg = match[1]!.toLowerCase();
  return {
    handle: RESERVED_HANDLES.has(seg) ? undefined : seg,
    tweetId: match[2]!,
  };
}

export function cleanXDocumentTitle(rawTitle: string): string {
  return (rawTitle || "")
    .replace(/^\(\d+\+?\)\s*/, "")
    .replace(/\s*\/\s*(?:X|Twitter)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isQuotedContainer(el: Element, article: HTMLElement): boolean {
  let cur: Element | null = el.parentElement;
  while (cur && cur !== article) {
    if (
      (cur.getAttribute("role") === "link" || cur.getAttribute("tabindex") === "0") &&
      (cur.querySelector('[data-testid="User-Name"]') || cur.querySelector('[data-testid="Tweet-User-Avatar"]'))
    ) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function findQuotedContainer(article: HTMLElement): HTMLElement | null {
  const candidates = Array.from(
    article.querySelectorAll<HTMLElement>('[role="link"], [tabindex="0"]'),
  );
  for (const cand of candidates) {
    if (cand.closest('[data-testid="User-Name"], [data-testid="Tweet-User-Avatar"]')) continue;
    const hasInnerAuthor =
      cand.querySelector('[data-testid="User-Name"]') ||
      cand.querySelector('[data-testid="Tweet-User-Avatar"]');
    if (!hasInnerAuthor) continue;
    // 确保不是外层包裹，只选最靠近内容的引用卡片
    const nested = Array.from(cand.querySelectorAll<HTMLElement>('[role="link"], [tabindex="0"]')).some(
      (c) =>
        c !== cand &&
        (c.querySelector('[data-testid="User-Name"]') || c.querySelector('[data-testid="Tweet-User-Avatar"]')),
    );
    if (!nested) return cand;
  }
  return null;
}

function getTweetArticles(doc: Document): HTMLElement[] {
  const scope = doc.querySelector<HTMLElement>('main, [role="main"]') ?? doc;
  const typed = Array.from(scope.querySelectorAll<HTMLElement>('article[data-testid="tweet"]'));
  if (typed.length > 0) return typed;
  return Array.from(scope.querySelectorAll<HTMLElement>("article"));
}

function getArticleStatusUrl(article: HTMLElement, baseUrl: string): string | undefined {
  const timeLinks = Array.from(article.querySelectorAll("time"))
    .filter((t) => !isQuotedContainer(t, article))
    .map((t) => t.closest("a[href]"))
    .filter((a): a is HTMLAnchorElement => !!a);
  for (const a of timeLinks) {
    const href = a.getAttribute("href")?.trim();
    if (!href) continue;
    try {
      const resolved = new URL(href, baseUrl);
      if (/\/status\/\d+(?:[/?#]|$)/.test(resolved.pathname)) {
        return `${resolved.origin}${resolved.pathname}`;
      }
    } catch { /* ignore invalid href */ }
  }
  const directLinks = Array.from(article.querySelectorAll("a[href]"))
    .filter((a) => !isQuotedContainer(a, article));
  for (const a of directLinks) {
    const href = a.getAttribute("href")?.trim();
    if (!href) continue;
    try {
      const resolved = new URL(href, baseUrl);
      const pathMatch = resolved.pathname.match(/^\/([^/]+)\/status\/(\d+)$/);
      if (pathMatch) {
        return `${resolved.origin}${resolved.pathname}`;
      }
    } catch { /* ignore invalid href */ }
  }
  return undefined;
}

export function findFocalXArticle(doc: Document, url: string): HTMLElement | null {
  const parsed = parseXStatusUrl(url);
  if (!parsed) return null;
  const targetRe = new RegExp(`/status/${parsed.tweetId}(?:[/?#]|$)`);
  const articles = getTweetArticles(doc);
  if (articles.length === 0) return null;

  // 第一轮：优先匹配 <time> 的父链接（最准确，不会命中引用推文或回复）
  for (const article of articles) {
    const times = Array.from(article.querySelectorAll("time")).filter(
      (t) => !isQuotedContainer(t, article),
    );
    for (const t of times) {
      const href = t.closest("a[href]")?.getAttribute("href") ?? "";
      if (targetRe.test(href)) return article;
    }
  }
  // 第二轮：退回非引用区域的精确 /status/<id> 链接
  for (const article of articles) {
    const links = Array.from(article.querySelectorAll("a[href]")).filter(
      (a) => !isQuotedContainer(a, article),
    );
    for (const a of links) {
      const href = a.getAttribute("href") ?? "";
      if (targetRe.test(href) && !/\/(?:analytics|quotes|retweets|likes|photo|video)(?:\/|$)/.test(href)) {
        return article;
      }
    }
  }
  return null;
}

function extractTweetAuthor(root: HTMLElement): { name: string; handle: string } {
  const userNameEl = root.querySelector<HTMLElement>('[data-testid="User-Name"]');
  let handle = "";
  let name = "";
  if (userNameEl) {
    for (const a of Array.from(userNameEl.querySelectorAll("a[href]"))) {
      const href = a.getAttribute("href")?.trim() ?? "";
      const m = href.match(/^(?:https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com)?\/([A-Za-z0-9_]{1,20})\/?$/);
      if (m) {
        const cand = m[1]!;
        if (!RESERVED_HANDLES.has(cand.toLowerCase())) {
          handle = cand;
          break;
        }
      }
    }
    if (!handle) {
      const atMatch = (userNameEl.textContent ?? "").match(/@([A-Za-z0-9_]{1,20})/);
      if (atMatch) handle = atMatch[1]!;
    }
    const walker = (node: Node): void => {
      if (name) return;
      if (node.nodeType === 3) {
        const t = (node.nodeValue ?? "").replace(/\s+/g, " ").trim();
        if (t && !t.startsWith("@") && t !== "·" && t !== "•") {
          name = t;
        }
        return;
      }
      if (node.nodeType === 1) {
        const el = node as Element;
        if (el.matches?.("svg, time, [aria-hidden='true']")) return;
        for (const c of Array.from(el.childNodes)) walker(c);
      }
    };
    walker(userNameEl);
  }
  return { name: name.trim(), handle: handle.trim() };
}

function resolveAbsoluteUrl(raw: string, baseUrl: string): string {
  try {
    const u = new URL(raw, baseUrl);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : raw;
  } catch {
    return raw;
  }
}

function upgradeTwitterImageUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (u.hostname === "pbs.twimg.com" && u.pathname.startsWith("/media/")) {
      const name = (u.searchParams.get("name") || "").toLowerCase();
      if (!name || ["small", "medium", "360x360", "240x240", "120x120", "thumb"].includes(name)) {
        u.searchParams.set("name", "large");
      }
      return u.href;
    }
  } catch { /* ignore */ }
  return raw;
}

function cleanTweetTextElement(src: HTMLElement, baseUrl: string, doc: Document): HTMLElement {
  const clone = src.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".sip-ext-tr, .sip-ext-root, .sip-ext-gloss, script, style, [hidden]").forEach((el) => el.remove());
  clone.querySelectorAll(".sip-ext-orig").forEach((wrap) => {
    while (wrap.firstChild) wrap.parentNode?.insertBefore(wrap.firstChild, wrap);
    wrap.remove();
  });
  for (const img of Array.from(clone.querySelectorAll("img"))) {
    const s = img.getAttribute("src") ?? "";
    const alt = img.getAttribute("alt") ?? "";
    if (alt && (/twimg\.com\/emoji|twemoji/i.test(s) || !s)) {
      img.replaceWith(doc.createTextNode(alt));
    }
  }
  for (const a of Array.from(clone.querySelectorAll("a[href]"))) {
    const rawHref = a.getAttribute("href")?.trim() ?? "";
    let href = resolveAbsoluteUrl(rawHref, baseUrl);
    const label = (a.textContent ?? "").replace(/\s+/g, " ").trim();
    if (
      /^https?:\/\/t\.co\//i.test(href) &&
      label &&
      !label.includes("…") &&
      !label.includes("...") &&
      /^(?:https?:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s]*)?$/i.test(label)
    ) {
      href = /^https?:\/\//i.test(label) ? label : `https://${label}`;
    }
    a.setAttribute("href", href);
    a.textContent = label || href;
  }
  const p = doc.createElement("p");
  // 保留换行，将多行文本转为 <br>
  const appendInline = (node: Node): void => {
    if (node.nodeType === 3) {
      const val = node.nodeValue ?? "";
      const parts = val.split("\n");
      parts.forEach((part, idx) => {
        if (idx > 0) p.appendChild(doc.createElement("br"));
        if (part) p.appendChild(doc.createTextNode(part));
      });
      return;
    }
    if (node.nodeType === 1) {
      const el = node as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (tag === "br") {
        p.appendChild(doc.createElement("br"));
        return;
      }
      if (tag === "a") {
        const a = doc.createElement("a");
        a.setAttribute("href", el.getAttribute("href") ?? "");
        a.textContent = (el.textContent ?? "").replace(/\s+/g, " ").trim();
        p.appendChild(a);
        return;
      }
      for (const child of Array.from(el.childNodes)) appendInline(child);
    }
  };
  for (const child of Array.from(clone.childNodes)) appendInline(child);
  return p;
}

function appendPhotos(container: HTMLElement, root: HTMLElement, doc: Document, baseUrl: string, excludeQuoted: boolean): void {
  const seen = new Set<string>();
  const imgs = Array.from(root.querySelectorAll<HTMLImageElement>('[data-testid="tweetPhoto"] img'));
  for (const img of imgs) {
    if (excludeQuoted && isQuotedContainer(img, root)) continue;
    const raw = (img.getAttribute("src") || img.getAttribute("data-src") || "").trim();
    if (!raw || raw.startsWith("data:") || raw.includes("profile_images")) continue;
    const resolved = upgradeTwitterImageUrl(resolveAbsoluteUrl(raw, baseUrl));
    if (!/^https?:\/\//i.test(resolved) || seen.has(resolved)) continue;
    seen.add(resolved);
    const p = doc.createElement("p");
    const out = doc.createElement("img");
    out.setAttribute("src", resolved);
    const alt = img.getAttribute("alt")?.trim();
    if (alt && alt.toLowerCase() !== "image") out.setAttribute("alt", alt);
    p.appendChild(out);
    container.appendChild(p);
  }
}

function extractSpacedText(root: Element): string {
  const chunks: string[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      const t = (node.nodeValue ?? "").replace(/\s+/g, " ").trim();
      if (t) chunks.push(t);
      return;
    }
    if (node.nodeType === 1) {
      const el = node as Element;
      if (el.matches?.("svg, script, style, [hidden], [aria-hidden='true']")) return;
      for (const child of Array.from(el.childNodes)) walk(child);
    }
  };
  walk(root);
  return chunks.join(" ").replace(/\s+/g, " ").trim();
}

function appendLinkCard(container: HTMLElement, root: HTMLElement, doc: Document, baseUrl: string): void {
  const cards = Array.from(root.querySelectorAll<HTMLElement>('[data-testid="card.wrapper"]'))
    .filter((c) => !isQuotedContainer(c, root));
  for (const card of cards) {
    const a = card.querySelector<HTMLAnchorElement>("a[href]");
    if (!a) continue;
    const href = resolveAbsoluteUrl(a.getAttribute("href")?.trim() ?? "", baseUrl);
    if (!/^https?:\/\//i.test(href)) continue;
    const label = extractSpacedText(a);
    const imgEl = card.querySelector<HTMLImageElement>("img[src]");
    const imgSrcRaw = imgEl?.getAttribute("src")?.trim() ?? "";
    if (imgSrcRaw && /^https?:\/\//i.test(imgSrcRaw)) {
      const w = Number(imgEl?.getAttribute("width") || 0);
      const h = Number(imgEl?.getAttribute("height") || 0);
      if ((!w || w > 48) && (!h || h > 48)) {
        const ip = doc.createElement("p");
        const im = doc.createElement("img");
        im.setAttribute("src", resolveAbsoluteUrl(imgSrcRaw, baseUrl));
        im.setAttribute("alt", label || "");
        ip.appendChild(im);
        container.appendChild(ip);
      }
    }
    const p = doc.createElement("p");
    const link = doc.createElement("a");
    link.setAttribute("href", href);
    link.textContent = label || href;
    p.appendChild(link);
    container.appendChild(p);
  }
}

function serializeCleanTweetHtml(article: HTMLElement, doc: Document, baseUrl: string): string {
  const container = doc.createElement("div");

  // X Long-form Article 视图
  const readView = article.querySelector<HTMLElement>(
    '[data-testid="twitterArticleReadView"], [data-testid="longformRichTextComponent"]',
  );
  if (readView) {
    const clone = readView.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".sip-ext-tr, .sip-ext-root, .sip-ext-gloss, script, style, button, [hidden], [aria-hidden='true']").forEach((el) => el.remove());
    clone.querySelectorAll(".sip-ext-orig").forEach((wrap) => {
      while (wrap.firstChild) wrap.parentNode?.insertBefore(wrap.firstChild, wrap);
      wrap.remove();
    });
    for (const a of Array.from(clone.querySelectorAll("a[href]"))) {
      const href = resolveAbsoluteUrl(a.getAttribute("href")?.trim() ?? "", baseUrl);
      a.setAttribute("href", href);
      const label = (a.textContent ?? "").replace(/\s+/g, " ").trim();
      if (label && !a.querySelector("img")) a.textContent = label;
    }
    for (const img of Array.from(clone.querySelectorAll("img"))) {
      const src = img.getAttribute("src") || img.getAttribute("data-src") || "";
      if (src && !src.startsWith("data:")) {
        img.setAttribute("src", upgradeTwitterImageUrl(resolveAbsoluteUrl(src, baseUrl)));
      }
    }
    container.appendChild(clone);
    return container.innerHTML.trim();
  }

  // 主推文正文（跳过引用推文里的 tweetText）
  const texts = Array.from(article.querySelectorAll<HTMLElement>('[data-testid="tweetText"]'))
    .filter((el) => !isQuotedContainer(el, article));
  for (const t of texts) {
    const cleanedP = cleanTweetTextElement(t, baseUrl, doc);
    if ((cleanedP.textContent ?? "").trim() || cleanedP.querySelector("img")) {
      container.appendChild(cleanedP);
    }
  }

  // 图片与外链卡片（跳过引用推文内资源）
  appendPhotos(container, article, doc, baseUrl, true);
  appendLinkCard(container, article, doc, baseUrl);

  // 引用推文 -> semantic blockquote
  const quoted = findQuotedContainer(article);
  if (quoted) {
    const bq = doc.createElement("blockquote");
    const qa = extractTweetAuthor(quoted);
    if (qa.name || qa.handle) {
      const hp = doc.createElement("p");
      const strong = doc.createElement("strong");
      strong.textContent = qa.name && qa.handle ? `${qa.name} (@${qa.handle})` : qa.handle ? `@${qa.handle}` : qa.name;
      hp.appendChild(strong);
      bq.appendChild(hp);
    }
    for (const qt of Array.from(quoted.querySelectorAll<HTMLElement>('[data-testid="tweetText"]'))) {
      const qp = cleanTweetTextElement(qt, baseUrl, doc);
      if ((qp.textContent ?? "").trim()) bq.appendChild(qp);
    }
    appendPhotos(bq, quoted, doc, baseUrl, false);
    if (bq.childNodes.length > 0) container.appendChild(bq);
  }

  return container.innerHTML.trim();
}

function buildXTitle(focalHtml: string, doc: Document): string {
  const tmp = doc.createElement("div");
  tmp.innerHTML = focalHtml;
  const firstLine = (tmp.querySelector("p")?.textContent ?? tmp.textContent ?? "")
    .replace(/https?:\/\/t\.co\/\S+/gi, "")
    .split(/\n+/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .find(Boolean) ?? "";
  if (firstLine) {
    const chars = Array.from(firstLine);
    return chars.length > 72 ? `${chars.slice(0, 72).join("").trim()}…` : firstLine;
  }
  return cleanXDocumentTitle(doc.title) || "X Post";
}

function extractPublished(article: HTMLElement): string | undefined {
  const times = Array.from(article.querySelectorAll("time[datetime]")).filter(
    (t) => !isQuotedContainer(t, article),
  );
  const raw = times[0]?.getAttribute("datetime")?.trim();
  if (!raw || !Number.isFinite(Date.parse(raw))) return undefined;
  return raw;
}

export const xAdapter: SiteClipAdapter = {
  id: "x",
  match(url: string): boolean {
    try {
      return X_HOSTS.has(new URL(url).hostname.toLowerCase());
    } catch {
      return false;
    }
  },
  cleanTitle: cleanXDocumentTitle,
  readingRoot(doc: Document, url: string): HTMLElement | null {
    return findFocalXArticle(doc, url);
  },
  extractClip(doc: Document, url: string): SiteClipResult | null {
    const parsed = parseXStatusUrl(url);
    if (!parsed) return null;
    const focalArticle = findFocalXArticle(doc, url);
    if (!focalArticle) return null;

    const focalAuthor = extractTweetAuthor(focalArticle);
    const focalHandle = (focalAuthor.handle || parsed.handle || "").toLowerCase();
    const focalHtml = serializeCleanTweetHtml(focalArticle, doc, url);

    const xThreadReplies: XThreadReply[] = [];
    const seenUrls = new Set<string>();
    const focalStatusUrl = getArticleStatusUrl(focalArticle, url);
    if (focalStatusUrl) seenUrls.add(focalStatusUrl);

    if (focalHandle) {
      const articles = getTweetArticles(doc);
      const focalIdx = articles.indexOf(focalArticle);
      if (focalIdx >= 0) {
        for (let i = focalIdx + 1; i < articles.length && xThreadReplies.length < MAX_THREAD_REPLIES; i += 1) {
          const candidate = articles[i]!;
          const candAuthor = extractTweetAuthor(candidate);
          const candHandle = candAuthor.handle.toLowerCase();
          if (!candHandle || candHandle !== focalHandle) {
            break;
          }
          const statusUrl = getArticleStatusUrl(candidate, url);
          if (statusUrl && seenUrls.has(statusUrl)) continue;
          if (statusUrl) seenUrls.add(statusUrl);
          const replyHtml = serializeCleanTweetHtml(candidate, doc, url);
          if (replyHtml) {
            xThreadReplies.push({ statusUrl, html: replyHtml });
          }
        }
      }
    }

    const parts = [focalHtml, ...xThreadReplies.map((r) => r.html)].filter(Boolean);
    const html = parts.join("<hr>");
    const author =
      focalAuthor.name && focalAuthor.handle
        ? `${focalAuthor.name} (@${focalAuthor.handle})`
        : focalAuthor.handle
          ? `@${focalAuthor.handle}`
          : focalAuthor.name || (parsed.handle ? `@${parsed.handle}` : "");

    return {
      title: buildXTitle(focalHtml, doc),
      author,
      published: extractPublished(focalArticle),
      siteName: "X",
      html,
      xThreadReplies,
    };
  },
};
