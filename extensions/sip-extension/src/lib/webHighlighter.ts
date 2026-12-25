/**
 * [INPUT]: Sip 划线、原文节点和选区锚点。selectionSavedEdits 独立写回改译。
 * [OUTPUT]: 双语排版变化后重新定位划线。跳转提示、批注和译文编辑器跟随可见原文。按原编号请求练习。
 * [POS]: 页面内的阅读标注层，复用划词定位。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { bindHighlightPractice, practiceButton } from "./highlightPractice.ts";
import { findQuoteRangeInText } from "./selectionAnchor.ts";
export { findQuoteRangeInText } from "./selectionAnchor.ts";
import { computePopoverPosition } from "./selectionPopover.ts";
import { bindTranslationEditor } from "./selectionSavedEdits.ts";
import { sendBgMessage } from "./storage.ts";
import type { WebHighlightItem } from "./types.ts";

const STYLE_ID = "sip-ext-web-highlights-style";
const NOTE_HOST_ID = "sip-ext-hl-note-host";
const PULSE_ID = "sip-ext-hl-pulse";
const COLORS = ["amber", "green", "blue", "pink"] as const;

type HighlightRegistry = {
  set: (name: string, highlight: unknown) => void;
  delete: (name: string) => void;
};

function getRegistry(): HighlightRegistry | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  return css?.highlights ?? null;
}

function getHighlightCtor(): (new (...ranges: Range[]) => unknown) | null {
  const ctor = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  return typeof ctor === "function" ? ctor : null;
}

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    ::highlight(sip-hl-amber) { background-color: rgba(251, 191, 36, 0.34); color: inherit; }
    ::highlight(sip-hl-green) { background-color: rgba(74, 222, 128, 0.28); color: inherit; }
    ::highlight(sip-hl-blue)  { background-color: rgba(96, 165, 250, 0.28); color: inherit; }
    ::highlight(sip-hl-pink)  { background-color: rgba(244, 114, 182, 0.28); color: inherit; }
  `;
  (document.head ?? document.documentElement).appendChild(style);
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function normalizeColor(raw?: string): (typeof COLORS)[number] {
  if (raw === "emerald") return "green";
  if (raw === "sky") return "blue";
  if (raw === "rose") return "pink";
  if (raw === "green" || raw === "blue" || raw === "pink") return raw;
  return "amber";
}

interface PaintedHighlight {
  item: WebHighlightItem;
  range: Range;
  text: string;
}

function isBound(entry: PaintedHighlight): boolean {
  const { range } = entry;
  return !range.collapsed && range.commonAncestorContainer.isConnected && range.toString() === entry.text;
}

export class WebHighlighter {
  private enabled = true;
  private items: WebHighlightItem[] = [];
  private painted: PaintedHighlight[] = [];
  private noteHost: HTMLDivElement | null = null;
  private noteAnchor: { id: string; url: string; panel: HTMLDivElement; line?: number } | null = null;
  private pulse: { id: string; url: string; ring: HTMLDivElement; started: number } | null = null;
  private overlayFrame: number | null = null;
  private paintFrame: number | null = null;
  private cancelPendingJump: (() => void) | null = null;
  private syncSeq = 0;

  constructor() {
    document.addEventListener("mousedown", (ev) => {
      if (this.noteHost && !ev.composedPath().includes(this.noteHost)) {
        this.closeNotePopover();
      }
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") this.dismissJump();
    });
    const mutations = new MutationObserver((records) => {
      if (!this.enabled || !this.items.length || this.paintFrame !== null) return;
      // 翻译会移动原文文本节点。浏览器的 Range 在节点移出旧父级时可能失效。
      if (this.painted.length === this.items.length && this.painted.every(isBound)) return;
      if (!records.some(({ target }) => {
        const parent = target instanceof Element ? target : target.parentElement;
        return parent && !parent.closest(".sip-ext-root,.sip-ext-tr");
      })) return;
      this.paintFrame = window.requestAnimationFrame(() => {
        this.paintFrame = null;
        this.paint();
      });
    });
    mutations.observe(document.documentElement, { childList: true, characterData: true, subtree: true });
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.clear();
    } else if (this.items.length > 0) {
      this.paint();
    }
  }

  async syncFromSip(url = location.href): Promise<number> {
    const seq = ++this.syncSeq;
    if (!this.enabled) return 0;
    try {
      const res = await sendBgMessage<{ ok?: boolean; highlights?: WebHighlightItem[] }>({
        type: "SIP_HIGHLIGHTS_BY_URL",
        url,
      });
      if (seq !== this.syncSeq || location.href !== url) return 0;
      if (res?.ok && Array.isArray(res.highlights)) {
        this.items = res.highlights;
        return this.paint();
      }
    } catch {
      // Silently idle when Sip is offline
    }
    return 0;
  }

  addLocalItem(item: WebHighlightItem): void {
    if (!item.quoteOrig) return;
    this.items = [item, ...this.items.filter((x) => x.id !== item.id)];
    if (this.enabled) this.paint();
  }

  getItems(): WebHighlightItem[] {
    return [...this.items];
  }

  getCount(): number {
    return this.items.length;
  }

  private resolveHighlight(id: string): PaintedHighlight | undefined {
    const current = this.painted.find((entry) => entry.item.id === id);
    if (current && isBound(current)) return current;
    this.paint();
    return this.painted.find((entry) => entry.item.id === id && isBound(entry));
  }

  jumpToHighlight(id: string): boolean {
    this.dismissJump();
    const target = this.resolveHighlight(id);
    if (!target) return false;
    const rect = target.range.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const url = location.href;
    const targetY = Math.max(0, window.scrollY + rect.top - window.innerHeight * 0.32);
    const distance = Math.abs(window.scrollY - targetY);
    let pollTimer: number | undefined;
    const finish = () => {
      this.cancelPendingJump = null;
      window.clearTimeout(pollTimer);
      window.removeEventListener("scrollend", reveal);
    };
    const reveal = () => {
      finish();
      if (location.href !== url) return;
      const visible = this.visibleHighlight(id, url);
      if (!visible) return;
      this.flashHighlight(id);
      this.openNotePopover(visible.highlight.item);
    };
    this.cancelPendingJump = finish;
    window.scrollTo({ top: targetY, behavior: distance < 4 ? "instant" : "smooth" });

    if (distance < 4) {
      reveal();
    } else {
      window.addEventListener("scrollend", reveal, { once: true });
      // 兼容没有 scrollend 的浏览器以及被打断的滚动。
      let lastY = window.scrollY;
      let stableTicks = 0;
      let elapsed = 0;
      const poll = () => {
        if (location.href !== url) {
          finish();
          return;
        }
        elapsed += 60;
        const curY = window.scrollY;
        if (Math.abs(curY - lastY) < 1 && (Math.abs(curY - targetY) < 4 || elapsed >= 420)) {
          stableTicks += 1;
        } else {
          stableTicks = 0;
        }
        lastY = curY;
        if (stableTicks >= 2 || elapsed >= 960) reveal();
        else pollTimer = window.setTimeout(poll, 60);
      };
      pollTimer = window.setTimeout(poll, 120);
    }
    return true;
  }

  private visibleHighlight(id: string, url: string, line?: number) {
    if (location.href !== url) return null;
    const highlight = this.resolveHighlight(id);
    if (!highlight) return null;
    const rect = (line === undefined ? undefined : highlight.range.getClientRects()[line])
      ?? highlight.range.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= window.innerHeight
      || rect.right <= 0 || rect.left >= window.innerWidth) return null;
    return { highlight, rect };
  }

  private removePulse(): void {
    this.pulse?.ring.remove();
    this.pulse = null;
  }

  private dismissJump(): void {
    this.cancelPendingJump?.();
    this.removePulse();
    this.closeNotePopover();
    if (this.overlayFrame !== null) window.cancelAnimationFrame(this.overlayFrame);
    this.overlayFrame = null;
  }

  private flashHighlight(id: string): void {
    this.removePulse();
    const ring = document.createElement("div");
    ring.id = PULSE_ID;
    ring.className = "sip-ext-root";
    ring.setAttribute("aria-hidden", "true");
    ring.style.cssText = "position:fixed;border-radius:6px;box-shadow:0 0 0 2px rgba(233,111,26,0.75);"
      + "background:rgba(233,111,26,0.12);pointer-events:none;z-index:2147483640;transition:opacity 0.6s ease";
    document.documentElement.appendChild(ring);
    this.pulse = { id, url: location.href, ring, started: performance.now() };
    this.trackOverlays();
  }

  private trackOverlays(): void {
    if (this.overlayFrame !== null) return;
    this.overlayFrame = window.requestAnimationFrame((now) => {
      this.overlayFrame = null;
      if (this.pulse) {
        const { id, url, ring, started } = this.pulse;
        const visible = this.visibleHighlight(id, url);
        if (!visible || now - started >= 1170) {
          this.removePulse();
        } else {
          const { rect } = visible;
          ring.style.left = `${rect.left - 4}px`;
          ring.style.top = `${rect.top - 3}px`;
          ring.style.width = `${rect.width + 8}px`;
          ring.style.height = `${rect.height + 6}px`;
          if (now - started >= 550) ring.style.opacity = "0";
        }
      }
      if (this.noteAnchor) {
        const { id, url, panel, line } = this.noteAnchor;
        const visible = this.visibleHighlight(id, url, line);
        if (!visible) {
          this.closeNotePopover();
        } else {
          const pos = computePopoverPosition(
            visible.rect,
            { width: panel.offsetWidth || 312, height: panel.offsetHeight || 200 },
            { width: window.innerWidth, height: window.innerHeight },
            10,
            8,
          );
          panel.style.left = `${pos.left}px`;
          panel.style.top = `${pos.top}px`;
        }
      }
      if (this.pulse || this.noteAnchor) this.trackOverlays();
    });
  }

  exportPageHighlightsMarkdown(): string {
    const title = document.title || location.href;
    const lines = [`# ${title}`, "", `来源：${location.href}`, ""];
    if (this.items.length === 0) {
      lines.push("本页暂无划线笔记。");
      return lines.join("\n");
    }
    for (const item of this.items) {
      lines.push(`> ${item.quoteOrig.replace(/\n/g, "\n> ")}`);
      if (item.quoteZh) lines.push(`> \n> ${item.quoteZh.replace(/\n/g, "\n> ")}`);
      if (item.note) lines.push("", `**批注**：${item.note}`);
      lines.push("", "---", "");
    }
    return lines.join("\n");
  }

  clear(): void {
    this.syncSeq++;
    this.items = [];
    const reg = getRegistry();
    for (const c of COLORS) reg?.delete(`sip-hl-${c}`);
    this.painted = [];
    this.dismissJump();
    if (this.paintFrame !== null) window.cancelAnimationFrame(this.paintFrame);
    this.paintFrame = null;
  }

  paint(): number {
    if (!this.enabled || !document.body) {
      this.clear();
      return 0;
    }
    const reg = getRegistry();
    const Ctor = getHighlightCtor();
    if (!reg || !Ctor) return 0;
    ensureStyles();

    const buckets: Record<(typeof COLORS)[number], Range[]> = {
      amber: [],
      green: [],
      blue: [],
      pink: [],
    };
    this.painted = [];

    const nodes: Array<{ node: Text; start: number; end: number }> = [];
    let fullText = "";
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    while ((n = walker.nextNode()) !== null) {
      const parent = n.parentElement;
      if (!parent) continue;
      if (
        parent.closest?.(
          "script,style,noscript,textarea,input,select,.sip-ext-root,.sip-ext-tr,.sip-ext-gloss",
        )
      ) {
        continue;
      }
      const val = n.nodeValue ?? "";
      if (!val) continue;
      nodes.push({ node: n as Text, start: fullText.length, end: fullText.length + val.length });
      fullText += val;
    }

    const resolvePos = (idx: number, end = false): { node: Text; offset: number } | null => {
      for (const entry of nodes) {
        if (end ? idx > entry.start && idx <= entry.end : idx >= entry.start && idx < entry.end) {
          return { node: entry.node, offset: idx - entry.start };
        }
      }
      return null;
    };

    for (const item of this.items) {
      const quote = (item.quoteOrig ?? "").trim();
      if (quote.length < 2) continue;
      let prefix: string | undefined;
      let suffix: string | undefined;
      try {
        const saved = item.anchorJson ? JSON.parse(item.anchorJson) : null;
        const anchor = saved?.quote ?? saved;
        if (anchor?.prefix) prefix = String(anchor.prefix);
        if (anchor?.suffix) suffix = String(anchor.suffix);
      } catch {
        // ignore invalid anchor JSON
      }
      const hit = findQuoteRangeInText(fullText, quote, prefix, suffix);
      if (!hit) continue;
      const startPos = resolvePos(hit.start);
      const endPos = resolvePos(hit.end, true);
      if (!startPos || !endPos) continue;
      try {
        const range = document.createRange();
        range.setStart(startPos.node, startPos.offset);
        range.setEnd(endPos.node, endPos.offset);
        const color = normalizeColor(item.color);
        buckets[color].push(range);
        this.painted.push({ item, range, text: range.toString() });
      } catch {
        // ignore invalid ranges
      }
    }

    for (const c of COLORS) {
      if (buckets[c].length > 0) {
        reg.set(`sip-hl-${c}`, new Ctor(...buckets[c]));
      } else {
        reg.delete(`sip-hl-${c}`);
      }
    }
    return this.painted.length;
  }

  handleClick(x: number, y: number): boolean {
    if (!this.enabled || this.painted.length === 0) return false;
    for (const p of this.painted) {
      if (!isBound(p)) continue;
      const rects = p.range.getClientRects();
      for (let i = 0; i < rects.length; i += 1) {
        const r = rects[i];
        if (x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2) {
          this.openNotePopover(p.item, i);
          return true;
        }
      }
    }
    return false;
  }

  private closeNotePopover(): void {
    this.noteHost?.remove();
    this.noteHost = null;
    this.noteAnchor = null;
  }

  private openNotePopover(item: WebHighlightItem, line?: number): void {
    this.closeNotePopover();
    const host = document.createElement("div");
    host.id = NOTE_HOST_ID;
    host.className = "sip-ext-root";
    host.style.cssText = "position:fixed;top:0;left:0;z-index:2147483646;";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; font-family: "LXGW WenKai", "Noto Serif SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
      button:focus-visible, textarea:focus-visible { outline: 2px solid #e96f1a; outline-offset: 2px; }
      .pop {
        position: fixed; width: 312px; max-width: calc(100vw - 20px);
        background: #fffdf9; color: #241f1a; border-radius: 13px;
        border: 1px solid rgba(36, 31, 26, 0.14);
        box-shadow: 0 14px 36px rgba(20, 15, 10, 0.2);
        padding: 11px 12px; display: flex; flex-direction: column; gap: 8px; font-size: 12px;
      }
      @media (prefers-color-scheme: dark) {
        .pop { background: #1e1c19; color: #f5f2ed; border-color: rgba(255,255,255,0.14); }
        textarea { background: rgba(255,255,255,0.06) !important; color: #f5f2ed !important; border-color: rgba(255,255,255,0.14) !important; }
        .btn-sec { background: rgba(255,255,255,0.08) !important; color: #f5f2ed !important; }
      }
      .quote { padding: 7px 9px; border-radius: 8px; background: rgba(251, 191, 36, 0.14); font-size: 11.5px; line-height: 1.45; max-height: 80px; overflow-y: auto; }
      .pop { max-height: calc(100vh - 20px); overflow-y: auto; overscroll-behavior: contain; overflow-wrap: anywhere; }
      .pop > * { flex-shrink: 0; }
      .pop [hidden], .status:empty { display:none; }
      .section { display:flex; flex-direction:column; gap:8px; }
      .zh { font-size: 12px; line-height: 1.55; max-height: 112px; overflow-y:auto; white-space:pre-wrap; }
      .edit-translation { border:0; background:transparent; color:inherit; font-size:12px; text-decoration:underline; text-underline-offset:3px; cursor:pointer; white-space:nowrap; padding:4px 2px; }
      [data-role="translation-editor"] textarea { min-height: 94px; line-height:1.6; }
      .pop button:disabled { opacity:0.55; }
      .row { flex-wrap:wrap; }
      .actions { display:flex; flex-wrap:wrap; gap:5px; align-items:center; }
      [data-act="practice-highlight"][aria-disabled="true"] { cursor:wait; opacity:0.68; }
      .pop .translation-row { flex-wrap:nowrap; align-items:baseline; }
      .pop .status { color:inherit; }
      .zh:empty { display:none; }
      textarea { width: 100%; min-height: 58px; border-radius: 8px; border: 1px solid rgba(36,31,26,0.14); padding: 6px 8px; font-size: 12px; resize: vertical; background: #fff; color: inherit; }
      .row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .btn-pri, .btn-sec { border-radius: 7px; padding: 4px 9px; font-size: 11.5px; font-weight: 600; cursor: pointer; border: 1px solid transparent; }
      .btn-pri { background: #e96f1a; color: #fff; }
      .btn-sec { background: #f2ede6; color: #2d2721; }
      .btn-del { background: transparent; color: #c2410c; border: none; font-size: 11px; cursor: pointer; font-weight: 600; }
      .status { font-size: 11px; color: #15803d; font-weight: 600; }
    `;
    const pop = document.createElement("div");
    pop.className = "pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "已保存划线批注");

    pop.innerHTML = `
      <div class="quote">${escapeHtml(item.quoteOrig)}</div>
      <div class="section" data-role="note-view">
        <div class="row translation-row">
          <div class="zh">${escapeHtml(item.quoteZh ?? "")}</div>
          <button type="button" class="edit-translation" data-act="edit-translation" hidden></button>
        </div>
        <textarea aria-label="批注" placeholder="写下你的批注或想法…">${escapeHtml(item.note ?? "")}</textarea>
        <div class="row">
          <button type="button" class="btn-del" data-act="del">删除划线</button>
          <div class="actions">
            <button type="button" class="btn-sec" data-act="copy">复制</button>
            ${practiceButton(item, "btn-sec")}
            <button type="button" class="btn-pri" data-act="save">保存批注</button>
          </div>
        </div>
      </div>
      <div class="section" data-role="translation-editor" hidden>
        <label for="sip-hl-translation">用自己的话翻译，复习时可作提示</label>
        <textarea id="sip-hl-translation" aria-label="划线译文"></textarea>
        <div class="row">
          <button type="button" class="btn-sec" data-act="cancel-translation">取消</button>
          <button type="button" class="btn-pri" data-act="save-translation">保存译文</button>
        </div>
      </div>
      <div class="status" role="status"></div>
    `;
    shadow.appendChild(style);
    shadow.appendChild(pop);
    document.documentElement.appendChild(host);
    this.noteHost = host;

    this.noteAnchor = { id: item.id, url: location.href, panel: pop, line };
    this.trackOverlays();

    bindTranslationEditor(pop, item);
    const ta = pop.querySelector<HTMLTextAreaElement>("[data-role=note-view] textarea")!;
    const status = pop.querySelector(".status")!;
    pop.tabIndex = -1;
    pop.focus({ preventScroll: true });
    bindHighlightPractice(pop, item.id,
      () => this.noteAnchor?.panel === pop && this.noteAnchor.url === location.href,
      (message) => { status.textContent = message; },
    );
    pop.querySelector("[data-act='copy']")?.addEventListener("click", async () => {
      const copied = await navigator.clipboard?.writeText(item.quoteOrig).then(() => true, () => false);
      status.textContent = copied ? "已复制原文" : "未能复制，请选中文字复制";
    });
    const saveNote = pop.querySelector<HTMLButtonElement>("[data-act='save']")!;
    saveNote.addEventListener("click", async () => {
      const nextNote = ta.value.trim();
      saveNote.disabled = true;
      const res = await sendBgMessage<{ ok?: boolean }>({
        type: "SIP_HIGHLIGHT_UPDATE",
        id: item.id,
        note: nextNote,
      }).catch(() => ({ ok: false }));
      saveNote.disabled = false;
      if (res?.ok) {
        item.note = nextNote;
        status.textContent = "已保存";
      } else {
        status.textContent = "失败";
      }
    });
    pop.querySelector("[data-act='del']")?.addEventListener("click", async () => {
      const res = await sendBgMessage<{ ok?: boolean }>({
        type: "SIP_HIGHLIGHT_DELETE",
        id: item.id,
      }).catch(() => ({ ok: false }));
      if (res?.ok) {
        this.items = this.items.filter((x) => x.id !== item.id);
        this.paint();
        this.closeNotePopover();
      }
    });
  }
}
