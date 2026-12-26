/**
 * [INPUT]: 原网页、可视区域、术语偏好与翻译缓存。
 * [OUTPUT]: 首屏和动态内容按需翻译，原位对照和恢复。
 * [POS]: 整页与单段共用翻译控制器，按当前页面与请求代次提交结果。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { commitTranslation } from "./translationLine.ts";
import { sendBgMessage } from "./storage.ts";
import {
  getCachedTranslations,
  makeCacheKey,
  putCachedTranslations,
} from "./translationCache.ts";
import type {
  BilingualDisplayMode,
  BilingualStyle,
  GlossaryEntry,
  TranslateEngine,
  TranslatePersona,
} from "./types.ts";

const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "CODE",
  "PRE",
  "KBD",
  "SAMP",
  "VAR",
  "SVG",
  "MATH",
  "CANVAS",
  "IFRAME",
  "NAV",
  "HEADER",
  "FOOTER",
  "ASIDE",
  "FORM",
  "BUTTON",
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "OPTION",
  "TIME",
]);

const TARGET_TAGS = new Set([
  "P",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "LI",
  "BLOCKQUOTE",
  "FIGCAPTION",
  "DD",
  "DT",
  "TD",
  "TH",
]);

const BLOCK_CHILD_TAGS = new Set([
  "P",
  "DIV",
  "SECTION",
  "ARTICLE",
  "UL",
  "OL",
  "LI",
  "TABLE",
  "BLOCKQUOTE",
  "PRE",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
]);

const PROTECTED_SELECTORS =
  ".monaco-editor,.CodeMirror,.cm-editor,.blob-code,.blob-code-inner,table.js-file-line-container,.highlight,.notranslate,[translate='no'],[role='textbox']";

const STYLE_ID = "sip-ext-bilingual-style";
const TR_CLASS = "sip-ext-tr";
const ORIG_CLASS = "sip-ext-orig";

export function fastTextHash(text: string): string {
  const norm = (text ?? "").replace(/\s+/g, " ").trim();
  let h = 2166136261;
  for (let i = 0; i < norm.length; i += 1) {
    h ^= norm.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${norm.length}:${(h >>> 0).toString(16)}`;
}

export function hasRecycledSourceChanged(
  recordedHash: string | undefined,
  currentCleanText: string,
): boolean {
  if (!recordedHash) return false;
  return recordedHash !== fastTextHash(currentCleanText);
}

export function isCodeOrFormElement(el: Element): boolean {
  if (SKIP_TAGS.has(el.tagName)) return true;
  const ce = el.getAttribute?.("contenteditable");
  if (ce === "true" || ce === "") return true;
  if (el.getAttribute?.("translate") === "no") return true;
  if (el.matches?.(PROTECTED_SELECTORS)) return true;
  if (el.querySelector?.("input,textarea,select,form,[contenteditable='true']")) {
    return true;
  }
  return false;
}

export function extractCleanSourceText(el: Element): string {
  const clone = el.cloneNode(true) as Element;
  clone.querySelectorAll?.(`.${TR_CLASS}, .sip-ext-gloss`).forEach((n) => n.remove());
  return (clone.textContent ?? "").replace(/\s+/g, " ").trim();
}

/**
 * Sorts items so blocks intersecting the current viewport translate FIRST (top-to-bottom),
 * followed by offscreen blocks ordered by vertical distance to viewport center.
 */
export function prioritizeViewportBlocks<T>(
  items: T[],
  viewportHeight: number,
  getRect: (item: T) => { top: number; bottom: number },
): T[] {
  const center = viewportHeight / 2;
  return [...items].sort((a, b) => {
    const ra = getRect(a);
    const rb = getRect(b);
    const aVisible = ra.bottom >= 0 && ra.top <= viewportHeight;
    const bVisible = rb.bottom >= 0 && rb.top <= viewportHeight;
    if (aVisible !== bVisible) return aVisible ? -1 : 1;
    if (aVisible && bVisible) return ra.top - rb.top;
    const da = Math.abs((ra.top + ra.bottom) / 2 - center);
    const db = Math.abs((rb.top + rb.bottom) / 2 - center);
    return da - db;
  });
}

export function isLikelyTargetLang(text: string, targetLang: "zh-CN" | "en"): boolean {
  const clean = text.replace(/\s+/g, "");
  if (!clean) return true;
  const hanziCount = (clean.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const jpKanaCount = (clean.match(/[\u3040-\u30ff]/g) ?? []).length;
  const hangulCount = (clean.match(/[\uac00-\ud7af]/g) ?? []).length;
  const latinCount = (clean.match(/[A-Za-z]/g) ?? []).length;
  const cyrillicCount = (clean.match(/[\u0400-\u04ff]/g) ?? []).length;

  if (targetLang === "zh-CN") {
    if (jpKanaCount >= 2 || hangulCount >= 2) return false;
    const total = Math.max(1, hanziCount + latinCount + cyrillicCount + jpKanaCount + hangulCount);
    return hanziCount / total > 0.35;
  }
  return latinCount > (hanziCount + jpKanaCount + hangulCount + cyrillicCount) * 3 && hanziCount < 2;
}

export function shouldTranslateText(text: string, targetLang: "zh-CN" | "en"): boolean {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length < 12 || clean.length > 2500) return false;
  if (!/[A-Za-z\u4e00-\u9fff\u3040-\u30ff]/.test(clean)) return false;
  if (isLikelyTargetLang(clean, targetLang)) return false;
  return true;
}

function isInsideSkipped(el: Element): boolean {
  let cur: Element | null = el;
  while (cur) {
    if (SKIP_TAGS.has(cur.tagName)) return true;
    if (cur.classList?.contains("sip-ext-root") || cur.classList?.contains(TR_CLASS)) return true;
    const ce = cur.getAttribute?.("contenteditable");
    if (ce === "true" || ce === "") return true;
    if (cur.getAttribute?.("translate") === "no") return true;
    if (cur.matches?.(PROTECTED_SELECTORS)) return true;
    cur = cur.parentElement;
  }
  return false;
}

function hasBlockChild(el: Element): boolean {
  for (let i = 0; i < el.children.length; i += 1) {
    const child = el.children[i];
    if (BLOCK_CHILD_TAGS.has(child.tagName)) return true;
  }
  return false;
}

const BLOCK_SELECTOR = [
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "blockquote",
  "figcaption",
  "dd",
  "dt",
  "td",
  "th",
  "div",
  '[data-testid="tweetText"]',
  ".commtext",
  ".titleline > a",
  '[slot="comment"] p',
  'shreddit-post [slot="title"]',
  ".md p",
  ".markdown-body p",
  ".markdown-body li",
  ".markdown-body blockquote",
  ".a3s.aiL div",
  ".a3s.aiL p",
  "blockquote.abstract",
  "h1.title",
].join(",");

function isSocialOrSiteBlock(el: Element): boolean {
  return Boolean(
    el.matches?.(
      '[data-testid="tweetText"], .commtext, .titleline > a, shreddit-post [slot="title"], blockquote.abstract, h1.title',
    ),
  );
}

export function extractTranslatableBlocks(
  root: Document | HTMLElement,
  targetLang: "zh-CN" | "en" = "zh-CN",
): HTMLElement[] {
  const nodes = Array.from(root.querySelectorAll<HTMLElement>(BLOCK_SELECTOR));
  const out: HTMLElement[] = [];
  const seen = new Set<Element>();

  for (const el of nodes) {
    if (seen.has(el)) continue;
    if (el.dataset?.sipTranslated === "1") continue;
    if (isInsideSkipped(el) || isCodeOrFormElement(el)) continue;

    if (isSocialOrSiteBlock(el)) {
      // Translate cohesive social/paper blocks directly
    } else if (el.tagName === "DIV") {
      if (hasBlockChild(el)) continue;
      const directText = (el.textContent ?? "").trim();
      if (directText.length < 28) continue;
    } else if (TARGET_TAGS.has(el.tagName)) {
      if (el.tagName === "LI" && hasBlockChild(el)) continue;
      if (el.tagName === "BLOCKQUOTE" && el.querySelector("p")) continue;
    } else {
      continue;
    }

    const text = extractCleanSourceText(el);
    if (!shouldTranslateText(text, targetLang)) continue;
    if (el.querySelector(`.${TR_CLASS}`)) continue;

    seen.add(el);
    out.push(el);
  }
  return out;
}

export function findTranslatableBlockFromTarget(
  target: Element | null,
  targetLang: "zh-CN" | "en" = "zh-CN",
): HTMLElement | null {
  let cur: Element | null = target;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    if (cur.classList?.contains("sip-ext-root") || cur.classList?.contains(TR_CLASS)) return null;
    if (cur instanceof HTMLElement && !isInsideSkipped(cur) && !isCodeOrFormElement(cur)) {
      if (isSocialOrSiteBlock(cur)) return cur;
      if (TARGET_TAGS.has(cur.tagName)) {
        if (cur.tagName === "LI" && hasBlockChild(cur)) {
          cur = cur.parentElement;
          continue;
        }
        const txt = extractCleanSourceText(cur);
        if (shouldTranslateText(txt, targetLang)) return cur;
      }
    }
    cur = cur.parentElement;
  }
  return null;
}

function canWrapOriginalSafely(el: HTMLElement): boolean {
  return !el.querySelector("input,textarea,select,form,pre,code,[contenteditable]");
}

function wrapOriginalChildren(el: HTMLElement): void {
  if (!canWrapOriginalSafely(el)) return;
  if (el.querySelector(`:scope > .${ORIG_CLASS}`)) return;
  const wrap = document.createElement("span");
  wrap.className = ORIG_CLASS;
  const toMove = Array.from(el.childNodes).filter(
    (node) => !(node instanceof HTMLElement && node.classList.contains(TR_CLASS)),
  );
  if (toMove.length === 0) return;
  el.insertBefore(wrap, toMove[0]);
  for (const node of toMove) {
    wrap.appendChild(node);
  }
}

function unwrapOriginalChildren(el: HTMLElement): void {
  const wraps = Array.from(el.querySelectorAll(`:scope > .${ORIG_CLASS}`));
  for (const wrap of wraps) {
    while (wrap.firstChild) {
      el.insertBefore(wrap.firstChild, wrap);
    }
    wrap.remove();
  }
}

function resetTranslatedElement(el: HTMLElement): void {
  el.querySelectorAll(`.${TR_CLASS}`).forEach((node) => node.remove());
  unwrapOriginalChildren(el);
  delete el.dataset.sipReady;
  delete el.dataset.sipCompare;
  delete el.dataset.sipTranslated;
  delete el.dataset.sipSourceHash;
  delete el.dataset.sipSingle;
}

function ensureBilingualStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    .${TR_CLASS} {
      display: block;
      margin-top: 6px;
      margin-bottom: 2px;
      font-size: 0.94em;
      line-height: 1.65;
      letter-spacing: 0.01em;
      font-family: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
      color: inherit;
      opacity: 0.88;
      transition: opacity 0.16s ease, filter 0.16s ease, background-color 0.16s ease;
    }
    .${TR_CLASS}[data-sip-style="subtle"] { opacity: 0.78; }
    .${TR_CLASS}[data-sip-style="tint"] {
      background: rgba(233, 111, 26, 0.075);
      border-radius: 8px;
      padding: 6px 10px;
      opacity: 0.94;
    }
    @media (prefers-color-scheme: dark) {
      .${TR_CLASS}[data-sip-style="tint"] { background: rgba(233, 111, 26, 0.14); }
    }
    .${TR_CLASS}[data-sip-style="underline"] {
      text-decoration: underline;
      text-decoration-style: dotted;
      text-decoration-color: rgba(233, 111, 26, 0.45);
      text-underline-offset: 4px;
      opacity: 0.9;
    }
    .${TR_CLASS}[data-sip-style="blur"] {
      filter: blur(5px);
      opacity: 0.72;
      cursor: pointer;
    }
    .${TR_CLASS}[data-sip-style="blur"]:hover { filter: none; opacity: 0.96; }
    .${TR_CLASS}[data-sip-loading="1"] { opacity: 0.5; font-size: 0.82em; }
    .${TR_CLASS}[data-sip-error="1"] { filter: none; color: inherit; opacity: 0.88; font-size: 0.82em; }
    html[data-sip-display-mode="translation-only"] [data-sip-ready="1"]:not([data-sip-compare]) > .${ORIG_CLASS} {
      display: none !important;
    }
    html[data-sip-display-mode="translation-only"] [data-sip-translated="1"] > .${TR_CLASS} {
      margin-top: 0;
      font-size: 1em;
      opacity: 0.96;
    }
  `;
  (document.head ?? document.documentElement).appendChild(style);
}

export class BilingualPageController {
  private active = false;
  private style: BilingualStyle = "subtle";
  private displayMode: BilingualDisplayMode = "bilingual";
  private engine: TranslateEngine = "auto";
  private persona: TranslatePersona = "standard";
  private glossary: GlossaryEntry[] = [];
  private targetLang: "zh-CN" | "en" = "zh-CN";
  private observer: IntersectionObserver | null = null;
  private domObserver: MutationObserver | null = null;
  private domDebounceTimer: number | null = null;
  private queue: HTMLElement[] = [];
  private flushingGeneration = -1;
  private flushTimer: number | null = null;
  private generation = 0;

  isActive(): boolean {
    return this.active;
  }

  getDisplayMode(): BilingualDisplayMode {
    return this.displayMode;
  }

  private glossarySig(): string {
    return this.glossary
      .map((g) => `${g.source.trim()}=${g.target.trim()}`)
      .filter((s) => s.length > 1)
      .sort()
      .join("|");
  }

  setOptions(opts: {
    style?: BilingualStyle;
    displayMode?: BilingualDisplayMode;
    engine?: TranslateEngine;
    persona?: TranslatePersona;
    glossary?: GlossaryEntry[];
    targetLang?: "zh-CN" | "en";
  }): void {
    const prevEngine = this.engine;
    const prevPersona = this.persona;
    const prevGlossary = this.glossarySig();
    const prevTarget = this.targetLang;

    if (opts.style) {
      this.style = opts.style;
      document.querySelectorAll<HTMLElement>(`.${TR_CLASS}`).forEach((el) => {
        el.dataset.sipStyle = this.style;
      });
    }
    if (opts.displayMode) {
      this.displayMode = opts.displayMode;
      this.syncDisplayModeAttr();
    }
    if (opts.engine) this.engine = opts.engine;
    if (opts.persona) this.persona = opts.persona;
    if (opts.glossary) this.glossary = opts.glossary;
    if (opts.targetLang) this.targetLang = opts.targetLang;

    // Invalidate in-flight replies & re-translate viewport-first when semantic settings change
    const semanticChanged =
      prevEngine !== this.engine ||
      prevPersona !== this.persona ||
      prevGlossary !== this.glossarySig() ||
      prevTarget !== this.targetLang;
    if (semanticChanged && this.active) {
      const mode = this.displayMode;
      this.disable();
      this.enable(mode);
    }
  }

  private syncDisplayModeAttr(): void {
    if (this.displayMode === "translation-only") {
      document.documentElement.dataset.sipDisplayMode = "translation-only";
      document.querySelectorAll<HTMLElement>("[data-sip-translated='1']").forEach((el) => {
        if (el.dataset.sipReady) wrapOriginalChildren(el);
      });
    } else {
      delete document.documentElement.dataset.sipDisplayMode;
    }
  }

  resetForNavigation(autoEnable: boolean): void {
    this.disable();
    if (autoEnable) {
      const gen = this.generation;
      window.setTimeout(() => {
        if (gen === this.generation) this.enable(this.displayMode);
      }, 180);
    }
  }

  enable(mode?: BilingualDisplayMode): void {
    if (mode) this.displayMode = mode;
    if (this.active) {
      this.syncDisplayModeAttr();
      return;
    }
    this.active = true;
    this.generation += 1;
    const gen = this.generation;
    ensureBilingualStyles();
    this.syncDisplayModeAttr();

    const blocks = extractTranslatableBlocks(document, this.targetLang);

    this.observer = new IntersectionObserver(
      (entries) => {
        if (!this.active || gen !== this.generation) return;
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const el = entry.target as HTMLElement;
            this.observer?.unobserve(el);
            this.enqueue(el);
          }
        }
      },
      { rootMargin: "240px 0px" },
    );

    for (const el of blocks) {
      this.observer.observe(el);
    }

    if (document.body) {
      this.domObserver = new MutationObserver((mutations) => {
        if (!this.active || gen !== this.generation) return;
        const touched = mutations.some((m) => {
          if (m.type === "characterData") {
            const p = m.target.parentElement;
            return Boolean(p && !p.closest(".sip-ext-root,.sip-ext-tr,.sip-ext-gloss"));
          }
          const target = m.target instanceof Element ? m.target : m.target.parentElement;
          if (target?.closest(".sip-ext-root,.sip-ext-tr,.sip-ext-gloss")) return false;
          return [...m.addedNodes, ...m.removedNodes].some((n) =>
            (n.nodeType === Node.TEXT_NODE && Boolean(n.textContent?.trim())) || (n instanceof Element && !n.matches(".sip-ext-root,.sip-ext-tr,.sip-ext-gloss,.sip-ext-orig"))
          );
        });
        if (!touched) return;
        if (this.domDebounceTimer !== null) return;
        this.domDebounceTimer = window.setTimeout(() => {
          this.domDebounceTimer = null;
          if (!this.active || gen !== this.generation || !this.observer) return;
          this.reconcileRecycledNodes();
          const fresh = extractTranslatableBlocks(document, this.targetLang);
          for (const el of fresh) {
            this.observer.observe(el);
          }
        }, 220);
      });
      this.domObserver.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
  }

  private reconcileRecycledNodes(): void {
    const existing = document.querySelectorAll<HTMLElement>("[data-sip-translated='1']");
    existing.forEach((el) => {
      if (!el.isConnected) return;
      const recorded = el.dataset.sipSourceHash;
      const currentClean = extractCleanSourceText(el);
      if (hasRecycledSourceChanged(recorded, currentClean)) {
        resetTranslatedElement(el);
        if (shouldTranslateText(currentClean, this.targetLang)) {
          this.observer?.observe(el);
        }
      }
    });
  }

  disable(): void {
    this.active = false;
    this.generation += 1;
    this.observer?.disconnect();
    this.observer = null;
    this.domObserver?.disconnect();
    this.domObserver = null;
    if (this.domDebounceTimer !== null) {
      window.clearTimeout(this.domDebounceTimer);
      this.domDebounceTimer = null;
    }
    this.queue = [];
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    delete document.documentElement.dataset.sipDisplayMode;
    document.querySelectorAll<HTMLElement>("[data-sip-translated]").forEach((el) => {
      resetTranslatedElement(el);
    });
    document.querySelectorAll(`.${TR_CLASS}`).forEach((node) => node.remove());
  }

  toggle(): boolean {
    if (this.active) {
      this.disable();
      return false;
    }
    this.enable();
    return true;
  }

  async translateSingleElement(el: HTMLElement): Promise<boolean> {
    if (isInsideSkipped(el) || isCodeOrFormElement(el)) return false;
    ensureBilingualStyles();
    if (el.dataset.sipSingle === "1") {
      resetTranslatedElement(el);
      return false;
    }
    if (el.dataset.sipTranslated === "1") return true;

    const text = extractCleanSourceText(el);
    if (!shouldTranslateText(text, this.targetLang)) return false;

    const expectedHash = fastTextHash(text);
    const gen = this.generation;
    const startedUrl = location.href;

    el.dataset.sipTranslated = "1";
    el.dataset.sipSingle = "1";
    el.dataset.sipSourceHash = expectedHash;
    const placeholder = document.createElement("span");
    placeholder.className = TR_CLASS;
    placeholder.dataset.sipStyle = this.style;
    placeholder.dataset.sipLoading = "1";
    placeholder.textContent = "翻译中…";
    el.appendChild(placeholder);

    try {
      const res = await sendBgMessage<{
        ok?: boolean;
        errorCode?: string;
        translations?: string[];
        error?: string;
      }>({
        type: "SIP_TRANSLATE_BATCH",
        texts: [text],
        target: this.targetLang,
        engine: this.engine,
        persona: this.persona,
        glossary: this.glossary,
        title: document.title,
        pageUrl: location.href,
      });
      // Reject stale replies after toggle, navigation, or recycled DOM node
      if (
        gen !== this.generation ||
        location.href !== startedUrl ||
        !el.isConnected ||
        fastTextHash(extractCleanSourceText(el)) !== expectedHash
      ) {
        return false;
      }
      if (!res?.ok && res?.errorCode === "consent_required") {
        this.paintConsentPrompt(el, placeholder, text);
        return false;
      }
      const tr = res?.ok ? (res.translations?.[0] ?? "").trim() : "";
      this.paint(el, placeholder, text, tr, res?.error);
      return Boolean(tr);
    } catch (err) {
      if (gen !== this.generation || location.href !== startedUrl || !el.isConnected) {
        return false;
      }
      this.paint(el, placeholder, text, "", err instanceof Error ? err.message : "翻译请求失败");
      return false;
    }
  }

  private paintConsentPrompt(el: HTMLElement, node: HTMLElement, text: string): void {
    if (node.parentElement !== el) return;
    node.removeAttribute("data-sip-loading");
    node.setAttribute("data-sip-error", "consent");
    node.textContent = "";
    const msg = document.createElement("span");
    msg.textContent = "未连接 Sip：允许启用免费在线翻译（文本将发往外部服务）？";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "允许并翻译";
    btn.style.cssText = "margin-left:8px;padding:2px 8px;border-radius:6px;border:1px solid currentColor;background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer;";
    btn.onclick = async (ev) => {
      ev.stopPropagation();
      btn.disabled = true;
      btn.textContent = "启用中…";
      await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { standaloneOnlineTranslateConsent: true } }).catch(() => {});
      resetTranslatedElement(el);
      void this.translateSingleElement(el);
    };
    node.append(msg, btn);
    void text;
  }

  private paint(el: HTMLElement, node: HTMLElement, text: string, value: string, error = ""): void {
    if (node.parentElement !== el || fastTextHash(extractCleanSourceText(el)) !== fastTextHash(text)) return;
    if (value.trim() && value.trim() !== text && this.displayMode === "translation-only") wrapOriginalChildren(el);
    commitTranslation(el, node, text, value, () => {
      const single = el.dataset.sipSingle === "1";
      resetTranslatedElement(el);
      if (single) void this.translateSingleElement(el);
      else if (this.active) this.enqueue(el);
    }, error);
  }

  private enqueue(el: HTMLElement): void {
    if (el.dataset.sipTranslated === "1" || isCodeOrFormElement(el)) return;
    const sourceText = extractCleanSourceText(el);
    if (!shouldTranslateText(sourceText, this.targetLang)) return;

    el.dataset.sipTranslated = "1";
    el.dataset.sipSourceHash = fastTextHash(sourceText);
    const placeholder = document.createElement("span");
    placeholder.className = TR_CLASS;
    placeholder.dataset.sipStyle = this.style;
    placeholder.dataset.sipLoading = "1";
    placeholder.textContent = "翻译中…";
    el.appendChild(placeholder);
    if (!this.queue.includes(el)) this.queue.push(el);
    if (this.flushTimer === null) {
      this.flushTimer = window.setTimeout(() => {
        this.flushTimer = null;
        void this.flushQueue();
      }, 80);
    }
  }

  private async flushQueue(): Promise<void> {
    if (this.flushingGeneration === this.generation || this.queue.length === 0 || !this.active) return;
    this.flushingGeneration = this.generation;
    const gen = this.generation;
    const startedUrl = location.href;
    const gSig = this.glossarySig();
    try {
      while (this.queue.length > 0 && this.active && gen === this.generation) {
        if (location.href !== startedUrl) return;
        // Viewport-first: always translate visible paragraphs before scrolled-past ones
        this.queue = prioritizeViewportBlocks(
          this.queue.filter((el) => el.isConnected && el.dataset.sipTranslated === "1"),
          window.innerHeight,
          (el) => el.getBoundingClientRect(),
        );
        const batch = this.queue.splice(0, 8);
        if (batch.length === 0) continue;

        const texts = batch.map((el) => extractCleanSourceText(el));
        const expectedHashes = texts.map((t) => fastTextHash(t));
        const keys = texts.map((text) =>
          makeCacheKey({
            engine: this.engine,
            persona: this.persona,
            glossarySig: gSig,
            target: this.targetLang,
            text,
          }),
        );
        const cached = await getCachedTranslations(keys);
        if (!this.active || gen !== this.generation || location.href !== startedUrl) return;

        const missIndices: number[] = [];
        const missTexts: string[] = [];
        batch.forEach((el, idx) => {
          if (!el.isConnected || fastTextHash(extractCleanSourceText(el)) !== expectedHashes[idx]) {
            return;
          }
          const hit = cached.get(keys[idx]);
          if (hit) {
            const node = el.querySelector<HTMLElement>(`.${TR_CLASS}`);
            if (node) this.paint(el, node, texts[idx], hit);
          } else {
            missIndices.push(idx);
            missTexts.push(texts[idx]);
          }
        });

        if (missTexts.length === 0) continue;

        try {
          const res = await sendBgMessage<{
            ok?: boolean;
            errorCode?: string;
            translations?: string[];
            error?: string;
          }>({
            type: "SIP_TRANSLATE_BATCH",
            texts: missTexts,
            target: this.targetLang,
            engine: this.engine,
            persona: this.persona,
            glossary: this.glossary,
            title: document.title,
            pageUrl: location.href,
          });
          if (!this.active || gen !== this.generation || location.href !== startedUrl) return;
          if (!res?.ok && res?.errorCode === "consent_required") {
            missIndices.forEach((origIdx, mIdx) => {
              const el = batch[origIdx];
              if (!el.isConnected) return;
              const node = el.querySelector<HTMLElement>(`.${TR_CLASS}`);
              if (node) this.paintConsentPrompt(el, node, missTexts[mIdx]);
            });
            continue;
          }
          const translations = res?.translations ?? [];
          const toCache: Array<{ key: string; value: string }> = [];
          missIndices.forEach((origIdx, mIdx) => {
            const el = batch[origIdx];
            if (!el.isConnected || fastTextHash(extractCleanSourceText(el)) !== expectedHashes[origIdx]) {
              return;
            }
            const node = el.querySelector<HTMLElement>(`.${TR_CLASS}`);
            if (!node) return;
            const tr = res?.ok ? (translations[mIdx] ?? "").trim() : "";
            this.paint(el, node, missTexts[mIdx], tr, res?.error);
            if (tr && tr !== missTexts[mIdx]) toCache.push({ key: keys[origIdx], value: tr });
          });
          if (toCache.length > 0) {
            void putCachedTranslations(toCache);
          }
        } catch (err) {
          if (!this.active || gen !== this.generation || location.href !== startedUrl) return;
          const msg = err instanceof Error ? err.message : "翻译请求失败";
          missIndices.forEach((origIdx) => {
            const node = batch[origIdx].querySelector<HTMLElement>(`.${TR_CLASS}`);
            if (!node) return;
            this.paint(batch[origIdx], node, texts[origIdx], "", msg);
          });
        }
      }
    } finally {
      if (this.flushingGeneration === gen) this.flushingGeneration = -1;
    }
  }
}
