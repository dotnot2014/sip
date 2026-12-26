/**
 * [INPUT]: 微信公众号文章 URL 与 Document（读取 #js_content 实时样式与元信息）。
 * [OUTPUT]: 高保真语义化 HTML（还原 ##/### 标题、> 引用卡片、无行号代码块、图注、高清懒加载图、分割线、视频/封面），并去除尾部噪声。
 * [POS]: 方案 A 微信公众号站点适配器，只读取原页面样式不修改原 DOM。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { SiteClipAdapter, SiteClipResult } from "./index.ts";

interface CapturedStyle {
  fontSize: number;
  fontWeight: number;
  textAlign: string;
  borderLeftWidth: number;
  borderLeftStyle: string;
  borderLeftColor: string;
  borderTopWidth: number;
  borderTopStyle: string;
  borderBottomWidth: number;
  borderBottomStyle: string;
  backgroundColor: string;
  paddingLeft: number;
  paddingTop: number;
}

const WECHAT_BOILERPLATE_PATTERNS: RegExp[] = [
  /^预览时标签不可点$/,
  /^继续滑动看下一个$/,
  /^轻触阅读原文$/,
  /^阅读原文$/,
  /^微信扫一扫[\s\S]*关注该公众号$/,
  /^赞赏$/,
  /^写留言$/,
  /^喜欢此内容的人还喜欢$/,
];

function parseInlineStyle(styleAttr: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!styleAttr) return map;
  for (const decl of styleAttr.split(";")) {
    const idx = decl.indexOf(":");
    if (idx <= 0) continue;
    const key = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim();
    if (key && val) map.set(key, val);
  }
  return map;
}

function parsePx(val: string | undefined): number {
  if (!val) return 0;
  const m = val.match(/([\d.]+)\s*(px|pt|em|rem)?/i);
  if (!m) return 0;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return 0;
  const unit = (m[2] || "px").toLowerCase();
  if (unit === "pt") return n * (4 / 3);
  if (unit === "em" || unit === "rem") return n * 16;
  return n;
}

function parseWeight(val: string | undefined): number {
  if (!val) return 0;
  const low = val.trim().toLowerCase();
  if (low === "bold" || low === "bolder") return 700;
  if (low === "normal" || low === "lighter") return 400;
  const n = Number(low);
  return Number.isFinite(n) ? n : 0;
}

function parseBorderShorthand(val: string | undefined): { width: number; style: string; color: string } {
  if (!val) return { width: 0, style: "", color: "" };
  const low = val.trim().toLowerCase();
  if (low === "none" || low === "0") return { width: 0, style: "none", color: "" };
  const width = parsePx(val);
  const styleMatch = low.match(/\b(solid|dashed|dotted|double|groove|ridge|inset|outset)\b/);
  const style = styleMatch?.[1] ?? (width > 0 ? "solid" : "");
  const colorMatch = val.match(/(rgba?\([^)]+\)|#[0-9a-f]{3,8}|[a-z]+)\s*$/i);
  return { width, style, color: colorMatch?.[1] ?? "" };
}

function isNonWhiteVisibleBg(bg: string): boolean {
  const low = (bg || "").trim().toLowerCase();
  if (!low || low === "transparent" || low === "inherit" || low === "initial" || low === "none") return false;
  if (low === "white" || low === "#fff" || low === "#ffffff" || low === "#fefefe") return false;
  const rgba = low.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/);
  if (rgba) {
    const r = Number(rgba[1]);
    const g = Number(rgba[2]);
    const b = Number(rgba[3]);
    const a = rgba[4] !== undefined ? Number(rgba[4]) : 1;
    if (a < 0.08) return false;
    if (r >= 252 && g >= 252 && b >= 252) return false;
    return true;
  }
  const hex = low.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/);
  if (hex) {
    const raw = hex[1]!;
    const full = raw.length === 3 ? raw.split("").map((c) => c + c).join("") : raw.slice(0, 6);
    const r = parseInt(full.slice(0, 2), 16);
    const g = parseInt(full.slice(2, 4), 16);
    const b = parseInt(full.slice(4, 6), 16);
    const alpha = raw.length === 8 ? parseInt(raw.slice(6, 8), 16) / 255 : 1;
    if (alpha < 0.08) return false;
    if (r >= 252 && g >= 252 && b >= 252) return false;
    return true;
  }
  return true;
}

function isTransparentBorderColor(color: string): boolean {
  const low = (color || "").trim().toLowerCase();
  if (!low) return false;
  if (low === "transparent") return true;
  const rgba = low.match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/);
  return !!rgba && Number(rgba[1]) < 0.08;
}

function captureStyle(live: Element): CapturedStyle {
  const inline = parseInlineStyle(live.getAttribute("style"));
  let computed: CSSStyleDeclaration | null = null;
  try {
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      computed = window.getComputedStyle(live);
    }
  } catch {
    computed = null;
  }

  const pick = (kebab: string, camel?: string): string => {
    const fromInline = inline.get(kebab);
    if (fromInline) return fromInline;
    if (computed && camel) {
      const val = (computed as unknown as Record<string, string>)[camel];
      if (val) return val;
    }
    return "";
  };

  const blShorthand = parseBorderShorthand(inline.get("border-left") ?? inline.get("border"));
  const btShorthand = parseBorderShorthand(inline.get("border-top") ?? inline.get("border"));
  const bbShorthand = parseBorderShorthand(inline.get("border-bottom") ?? inline.get("border"));
  const paddingRaw = inline.get("padding") ?? "";
  const paddingParts = paddingRaw.split(/\s+/).filter(Boolean);
  const padTopInline = parsePx(inline.get("padding-top") ?? paddingParts[0]);
  const padLeftInline = parsePx(
    inline.get("padding-left") ?? paddingParts[3] ?? paddingParts[1] ?? paddingParts[0],
  );

  return {
    fontSize: parsePx(pick("font-size", "fontSize")),
    fontWeight: parseWeight(pick("font-weight", "fontWeight")),
    textAlign: (pick("text-align", "textAlign") || "").toLowerCase(),
    borderLeftWidth: parsePx(pick("border-left-width", "borderLeftWidth")) || blShorthand.width,
    borderLeftStyle: (pick("border-left-style", "borderLeftStyle") || blShorthand.style).toLowerCase(),
    borderLeftColor: pick("border-left-color", "borderLeftColor") || blShorthand.color,
    borderTopWidth: parsePx(pick("border-top-width", "borderTopWidth")) || btShorthand.width,
    borderTopStyle: (pick("border-top-style", "borderTopStyle") || btShorthand.style).toLowerCase(),
    borderBottomWidth: parsePx(pick("border-bottom-width", "borderBottomWidth")) || bbShorthand.width,
    borderBottomStyle: (pick("border-bottom-style", "borderBottomStyle") || bbShorthand.style).toLowerCase(),
    backgroundColor: pick("background-color", "backgroundColor") || inline.get("background") || "",
    paddingLeft: parsePx(computed?.paddingLeft) || padLeftInline,
    paddingTop: parsePx(computed?.paddingTop) || padTopInline,
  };
}

function cloneWithStyles(live: Element, styleMap: WeakMap<Element, CapturedStyle>): HTMLElement {
  const clone = live.cloneNode(false) as HTMLElement;
  styleMap.set(clone, captureStyle(live));
  const skip = (el: Element) =>
    el.matches?.(".sip-ext-tr, .sip-ext-root, .sip-ext-gloss, script, style, noscript, [hidden], [aria-hidden='true']");
  const sourceNodes = (live as HTMLElement).shadowRoot
    ? Array.from((live as HTMLElement).shadowRoot!.childNodes)
    : Array.from(live.childNodes);
  for (const child of sourceNodes) {
    if (child.nodeType === 1) {
      const el = child as Element;
      if (skip(el)) continue;
      clone.appendChild(cloneWithStyles(el, styleMap));
    } else {
      clone.appendChild(child.cloneNode(true));
    }
  }
  return clone;
}

function cleanText(raw: string): string {
  return (raw || "")
    .replace(/\u00a0/g, " ")
    .replace(/[\u200b\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeWechatPublished(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  const isoMatch = s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:\s+(\d{1,2}):(\d{2}))?/);
  if (isoMatch) {
    const y = isoMatch[1]!;
    const m = isoMatch[2]!.padStart(2, "0");
    const d = isoMatch[3]!.padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  if (Number.isFinite(Date.parse(s))) return new Date(s).toISOString().slice(0, 10);
  return undefined;
}

function resolveHttpUrl(raw: string, baseUrl: string): string | null {
  const s = (raw || "").trim();
  if (!s || s.startsWith("blob:") || s.startsWith("data:")) return null;
  try {
    const u = new URL(s, baseUrl);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

function cleanNbspOutsideCode(root: HTMLElement): void {
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      const parent = node.parentElement;
      if (parent && parent.closest("pre, code")) return;
      if (node.nodeValue) {
        node.nodeValue = node.nodeValue.replace(/\u00a0/g, " ").replace(/[\u200b\ufeff]/g, "");
      }
      return;
    }
    if (node.nodeType === 1) {
      const el = node as Element;
      if (el.matches?.("pre, code")) return;
      for (const child of Array.from(el.childNodes)) walk(child);
    }
  };
  walk(root);
}

function normalizeCodeBlocks(root: HTMLElement, doc: Document): void {
  const snippets = Array.from(
    root.querySelectorAll<HTMLElement>(".code-snippet__fix, .code-snippet__js, .code-snippet"),
  );
  for (const snippet of snippets) {
    if (!snippet.parentElement) continue;
    // 跳过已被外层 snippet 处理掉的嵌套节点
    if (snippet.parentElement.closest(".code-snippet__fix, .code-snippet__js, .code-snippet")) continue;
    snippet.querySelectorAll(".code-snippet__line-index").forEach((el) => el.remove());
    const preEl = snippet.querySelector("pre[data-lang], pre") ?? snippet;
    const lang = (
      preEl.getAttribute("data-lang") ||
      snippet.getAttribute("data-lang") ||
      ""
    ).trim();
    const codeLines = Array.from(snippet.querySelectorAll("code"));
    let codeText = "";
    if (codeLines.length > 1) {
      codeText = codeLines.map((c) => c.textContent ?? "").join("\n");
    } else if (codeLines.length === 1) {
      codeText = codeLines[0]!.textContent ?? "";
    } else {
      codeText = snippet.textContent ?? "";
    }
    const pre = doc.createElement("pre");
    const code = doc.createElement("code");
    if (lang) code.setAttribute("class", `language-${lang}`);
    code.textContent = codeText.replace(/\n+$/, "");
    pre.appendChild(code);
    snippet.replaceWith(pre);
  }
}

function hydrateWechatImages(root: HTMLElement, baseUrl: string): void {
  for (const img of Array.from(root.querySelectorAll("img"))) {
    const dataSrc = img.getAttribute("data-src")?.trim() || img.getAttribute("data-original")?.trim();
    const src = img.getAttribute("src")?.trim() || "";
    const picked = dataSrc || (src && !src.startsWith("data:") ? src : "");
    if (!picked || picked.startsWith("data:image/svg+xml")) {
      img.remove();
      continue;
    }
    const resolved = resolveHttpUrl(picked, baseUrl);
    if (!resolved) {
      img.remove();
      continue;
    }
    const w = Number((img.getAttribute("width") || "").replace(/px/i, "")) || 0;
    const h = Number((img.getAttribute("height") || "").replace(/px/i, "")) || 0;
    const alt = (img.getAttribute("alt") || "").trim();
    if (
      (/res\.wx\.qq\.com/i.test(resolved) && /icon|spacer|blank|emoji/i.test(resolved)) ||
      (!alt && ((w > 0 && w <= 24) || (h > 0 && h <= 24)))
    ) {
      img.remove();
      continue;
    }
    img.setAttribute("src", resolved);
    img.removeAttribute("data-src");
  }
}

function isImageOnlyBlock(el: Element): boolean {
  if (!el.querySelector("img")) return false;
  return cleanText(el.textContent ?? "").length === 0;
}

function getEffectiveStyle(el: Element, styleMap: WeakMap<Element, CapturedStyle>): CapturedStyle {
  return styleMap.get(el) ?? captureStyle(el);
}

function isBoldBlock(el: Element, styleMap: WeakMap<Element, CapturedStyle>): boolean {
  const st = getEffectiveStyle(el, styleMap);
  if (st.fontWeight >= 600) return true;
  if (el.querySelector("strong, b")) {
    const boldText = Array.from(el.querySelectorAll("strong, b"))
      .map((n) => cleanText(n.textContent ?? ""))
      .join("");
    const total = cleanText(el.textContent ?? "");
    if (total && boldText.length >= total.length * 0.7) return true;
  }
  const innerSpan = el.querySelector("span");
  if (innerSpan) {
    const spText = cleanText(innerSpan.textContent ?? "");
    const total = cleanText(el.textContent ?? "");
    if (total && spText.length >= total.length * 0.7 && getEffectiveStyle(innerSpan, styleMap).fontWeight >= 600) {
      return true;
    }
  }
  return false;
}

function getEffectiveFontSize(el: Element, styleMap: WeakMap<Element, CapturedStyle>): number {
  const own = getEffectiveStyle(el, styleMap).fontSize;
  if (own > 0) return own;
  const total = cleanText(el.textContent ?? "");
  if (!total) return 0;
  for (const child of Array.from(el.querySelectorAll("span, strong, b"))) {
    const cs = getEffectiveStyle(child, styleMap).fontSize;
    if (cs > 0 && cleanText(child.textContent ?? "").length >= total.length * 0.7) {
      return cs;
    }
  }
  return 0;
}

function hasVisibleLeftBorder(st: CapturedStyle): boolean {
  return (
    st.borderLeftWidth >= 2 &&
    st.borderLeftStyle !== "" &&
    st.borderLeftStyle !== "none" &&
    st.borderLeftStyle !== "hidden" &&
    !isTransparentBorderColor(st.borderLeftColor)
  );
}

function isBorderDivider(el: Element, styleMap: WeakMap<Element, CapturedStyle>): boolean {
  if (cleanText(el.textContent ?? "").length > 0 || el.querySelector("img, video, pre, table")) return false;
  const st = getEffectiveStyle(el, styleMap);
  const top = st.borderTopWidth >= 1 && st.borderTopStyle !== "" && st.borderTopStyle !== "none";
  const bottom = st.borderBottomWidth >= 1 && st.borderBottomStyle !== "" && st.borderBottomStyle !== "none";
  return top || bottom;
}

function extractVideoAndCover(doc: Document, root: HTMLElement, baseUrl: string): { videoUrl?: string; cover?: string } {
  let videoUrl: string | undefined;
  let cover: string | undefined;
  for (const v of Array.from(root.querySelectorAll("video"))) {
    const direct = v.getAttribute("src") || v.querySelector("source")?.getAttribute("src") || "";
    const resolved = resolveHttpUrl(direct, baseUrl);
    if (resolved) {
      videoUrl = resolved;
      const poster = resolveHttpUrl(v.getAttribute("poster") || "", baseUrl);
      if (poster) cover = poster;
      break;
    }
  }
  if (!cover) {
    const iframeCover = root.querySelector("iframe.video_iframe")?.getAttribute("data-cover") || "";
    const resolvedIframe = resolveHttpUrl(iframeCover, baseUrl);
    if (resolvedIframe) cover = resolvedIframe;
  }
  if (!cover) {
    const ogImg = doc.querySelector('meta[property="og:image"]')?.getAttribute("content") || "";
    const resolvedOg = resolveHttpUrl(ogImg, baseUrl);
    if (resolvedOg) cover = resolvedOg;
  }
  return { videoUrl, cover };
}

function transformWechatContent(clone: HTMLElement, doc: Document, styleMap: WeakMap<Element, CapturedStyle>, baseUrl: string): void {
  clone.querySelectorAll(".sip-ext-orig").forEach((wrap) => {
    while (wrap.firstChild) wrap.parentNode?.insertBefore(wrap.firstChild, wrap);
    wrap.remove();
  });

  hydrateWechatImages(clone, baseUrl);
  normalizeCodeBlocks(clone, doc);
  cleanNbspOutsideCode(clone);

  const totalTextLen = cleanText(clone.textContent ?? "").length;

  // 1. 移除微信尾部/交互噪声块
  for (const el of Array.from(clone.querySelectorAll("section, p, div, span"))) {
    if (!el.parentElement || el === clone) continue;
    if (el.querySelector("img, pre, code")) continue;
    const t = cleanText(el.textContent ?? "");
    if (t && WECHAT_BOILERPLATE_PATTERNS.some((re) => re.test(t))) {
      el.remove();
    }
  }

  // 2. 分割线
  for (const el of Array.from(clone.querySelectorAll("section, div"))) {
    if (!el.parentElement || el === clone) continue;
    if (el.closest("pre, blockquote, table")) continue;
    if (isBorderDivider(el, styleMap)) {
      el.replaceWith(doc.createElement("hr"));
    }
  }

  // 3. 引用卡片 / 浅底高亮框 -> <blockquote>
  const calloutCandidates = Array.from(clone.querySelectorAll("section, div")).filter((el) => el !== clone);
  for (const el of calloutCandidates) {
    if (!el.parentElement || el.closest("blockquote, pre, table, li")) continue;
    if (el.querySelector("pre, blockquote, h1, h2, h3, table")) continue;
    const text = cleanText(el.textContent ?? "");
    if (text.length < 10 || text.length > 800) continue;
    if (totalTextLen > 0 && text.length >= totalTextLen * 0.5) continue;
    const st = getEffectiveStyle(el, styleMap);
    const isLeftBar = hasVisibleLeftBorder(st);
    const isTintedBox = isNonWhiteVisibleBg(st.backgroundColor) && (st.paddingLeft >= 6 || st.paddingTop >= 6);
    if (!isLeftBar && !isTintedBox) continue;
    const bq = doc.createElement("blockquote");
    while (el.firstChild) bq.appendChild(el.firstChild);
    el.replaceWith(bq);
  }

  // 4. 小标题还原 -> <h2> / <h3>
  const headingCandidates = Array.from(clone.querySelectorAll("section, p, div")).filter((el) => el !== clone);
  for (const el of headingCandidates) {
    if (!el.parentElement || el.closest("blockquote, pre, table, li, h1, h2, h3, h4")) continue;
    if (el.querySelector("img, pre, blockquote, table, h1, h2, h3, section, p, div")) continue;
    const text = cleanText(el.textContent ?? "");
    if (text.length < 2 || text.length > 60) continue;
    if (text.endsWith("。") && text.length > 16) continue;
    const fs = getEffectiveFontSize(el, styleMap);
    const bold = isBoldBlock(el, styleMap);
    let tag: "h2" | "h3" | null = null;
    if (fs >= 20 || (fs >= 19 && bold)) {
      tag = "h2";
    } else if (fs >= 17 && bold) {
      tag = "h3";
    } else if (fs >= 19) {
      tag = "h2";
    }
    if (!tag) continue;
    const heading = doc.createElement(tag);
    heading.textContent = text;
    el.replaceWith(heading);
  }

  // 5. 图片下方居中或小字号图注 -> <p><em>...</em></p>
  const blocks = Array.from(clone.querySelectorAll("p, section, div")).filter((el) => el !== clone);
  for (const el of blocks) {
    if (!el.parentElement || el.closest("pre, blockquote, table, h1, h2, h3, h4")) continue;
    if (el.querySelector("img, pre, blockquote, table, h1, h2, h3, p, section, div")) continue;
    const text = cleanText(el.textContent ?? "");
    if (text.length < 2 || text.length > 80) continue;
    const st = getEffectiveStyle(el, styleMap);
    const fs = getEffectiveFontSize(el, styleMap);
    const isCaptionStyle = st.textAlign === "center" || (fs > 0 && fs <= 14);
    if (!isCaptionStyle) continue;
    let prev = el.previousElementSibling;
    while (prev && cleanText(prev.textContent ?? "").length === 0 && !prev.querySelector("img")) {
      prev = prev.previousElementSibling;
    }
    if (prev && isImageOnlyBlock(prev)) {
      const p = doc.createElement("p");
      const em = doc.createElement("em");
      em.textContent = text;
      p.appendChild(em);
      el.replaceWith(p);
    }
  }
}

export const wechatAdapter: SiteClipAdapter = {
  id: "wechat",
  match(url: string): boolean {
    try {
      return new URL(url).hostname.toLowerCase() === "mp.weixin.qq.com";
    } catch {
      return false;
    }
  },
  readingRoot(doc: Document): HTMLElement | null {
    return doc.querySelector<HTMLElement>("#js_content");
  },
  extractClip(doc: Document, url: string): SiteClipResult | null {
    const root = doc.querySelector<HTMLElement>("#js_content");
    if (!root) return null;

    const styleMap = new WeakMap<Element, CapturedStyle>();
    const clone = cloneWithStyles(root, styleMap);
    transformWechatContent(clone, doc, styleMap, url);

    const { videoUrl, cover } = extractVideoAndCover(doc, root, url);

    const title =
      cleanText(doc.querySelector("#activity-name")?.textContent ?? "") ||
      cleanText(doc.querySelector('meta[property="og:title"]')?.getAttribute("content") ?? "") ||
      cleanText(doc.title) ||
      url;

    const personalAuthor = cleanText(doc.querySelector("#js_author_name")?.textContent ?? "");
    const accountName = cleanText(doc.querySelector("#js_name")?.textContent ?? "");
    const author =
      personalAuthor && accountName && personalAuthor !== accountName
        ? `${personalAuthor} · ${accountName}`
        : accountName || personalAuthor || cleanText(doc.querySelector('meta[name="author"]')?.getAttribute("content") ?? "");

    const published =
      normalizeWechatPublished(doc.querySelector("#publish_time")?.textContent ?? undefined) ??
      normalizeWechatPublished(doc.querySelector('meta[property="article:published_time"]')?.getAttribute("content") ?? undefined);

    return {
      title,
      author,
      published,
      siteName: "微信公众号",
      html: clone.innerHTML.trim(),
      videoUrl,
      cover,
    };
  },
};
