/**
 * [INPUT]: 无外部依赖，接收来自 RSS/公众号桥接（如 wechat2rss /link-proxy/）的链接、HTML 与摘要文本。
 * [OUTPUT]: 导出 WECHAT_OPEN_IN_BROWSER_LABEL、isWechatMobileOpenText、unwrapWechatLinkProxyUrl、rewriteWechatLinkProxyHtml、stripWechatOpenTail。
 * [POS]: 纯工具模块，将仅限移动端的微信跳转链接解包为桌面浏览器可直接打开的 mp.weixin.qq.com 原文链接，避免经 Safari 唤起桌面微信却不加载文章。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export const WECHAT_OPEN_IN_BROWSER_LABEL = "在浏览器打开微信原文";

const MOBILE_OPEN_TEXT_RE = /^(?:跳转微信打开|在微信中打开|微信打开)$/;
const WECHAT_SCHEME_RE = /^(?:weixin|wechat):\/\//i;
const LINK_PROXY_PATH_RE = /^\/link-proxy\/?$/i;
const ANCHOR_RE = /<a\b([^>]*?)\bhref=(["'])([^"']+)\2([^>]*)>([\s\S]*?)<\/a>/gi;

function isWechatArticleHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  return h === "mp.weixin.qq.com" || h.endsWith(".weixin.qq.com");
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, "").replace(/&nbsp;/gi, " ");
}

/** Checks whether an anchor label is a mobile-only "open in WeChat" prompt. */
export function isWechatMobileOpenText(text: string): boolean {
  return MOBILE_OPEN_TEXT_RE.test((text ?? "").trim());
}

/**
 * Unwraps `wechat2rss` `/link-proxy/?u=...` links (or falls back from `weixin://` / `wechat://`
 * schemes to a `mp.weixin.qq.com` `baseUrl`) so desktop browsers open the exact article URL directly.
 */
export function unwrapWechatLinkProxyUrl(
  rawUrl: string,
  baseUrl?: string | null
): string | null {
  const cleaned = (rawUrl ?? "").trim().replace(/&amp;/gi, "&");
  if (!cleaned) return null;

  if (WECHAT_SCHEME_RE.test(cleaned)) {
    const base = (baseUrl ?? "").trim();
    if (!base) return null;
    try {
      const parsedBase = new URL(base);
      if (
        (parsedBase.protocol === "http:" || parsedBase.protocol === "https:") &&
        isWechatArticleHost(parsedBase.hostname)
      ) {
        return parsedBase.href;
      }
    } catch {
      return null;
    }
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!LINK_PROXY_PATH_RE.test(parsed.pathname)) return null;

  let targetRaw = (parsed.searchParams.get("u") ?? "").trim();
  if (!targetRaw) return null;

  if (/^https?%3A/i.test(targetRaw)) {
    try {
      targetRaw = decodeURIComponent(targetRaw).trim();
    } catch {
      // Keep single-decoded value if secondary decoding fails
    }
  }

  let target: URL;
  try {
    target = new URL(targetRaw);
  } catch {
    return null;
  }

  if (
    (target.protocol === "http:" || target.protocol === "https:") &&
    isWechatArticleHost(target.hostname)
  ) {
    return target.href;
  }

  return null;
}

/** Rewrites `/link-proxy/` and `weixin://` anchor tags in raw HTML to direct browser links. */
export function rewriteWechatLinkProxyHtml(
  rawHtml: string,
  baseUrl?: string | null
): string {
  if (!rawHtml) return "";
  return rawHtml.replace(
    ANCHOR_RE,
    (full, before: string, quote: string, href: string, after: string, inner: string) => {
      const unwrapped = unwrapWechatLinkProxyUrl(href, baseUrl);
      if (!unwrapped) return full;
      const nextInner = isWechatMobileOpenText(stripTags(inner))
        ? WECHAT_OPEN_IN_BROWSER_LABEL
        : inner;
      return `<a${before}href=${quote}${escapeHtmlAttr(unwrapped)}${quote}${after}>${nextInner}</a>`;
    }
  );
}

/** Strips trailing "跳转微信打开" boilerplate left behind in RSS summaries. */
export function stripWechatOpenTail(summary: string): string {
  if (!summary) return "";
  return summary.replace(/\s*跳转微信打开\s*$/, "").trimEnd();
}
