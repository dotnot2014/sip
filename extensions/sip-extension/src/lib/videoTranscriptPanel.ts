/**
 * [INPUT]: 视频字幕时间轴、生词索引与播放器/伴读回调。
 * [OUTPUT]: 筛选与定位字幕，提供 AI 伴读主入口、单句问 AI 固定槽位按钮，以及带格式切换菜单（双语+时间戳 / 纯文本 / 仅原文）的复制字幕按钮；支持暗色页面适配与滚动位置保持。
 * [POS]: 由字幕控制器挂载。播放、查词、打开伴读与单句追问交还调用方。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { CaptionCue, VocabIndexItem } from "./types.ts";

const PANEL_HOST_ID = "sip-ext-transcript-panel-host";

export type TranscriptCopyFormat = "bilingual" | "plain" | "original";

const COPY_FORMAT_OPTIONS: Array<{ id: TranscriptCopyFormat; label: string }> = [
  { id: "bilingual", label: "双语 + 时间戳" },
  { id: "plain", label: "纯文本（无时间戳）" },
  { id: "original", label: "仅原文" },
];

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export function formatTranscriptCopy(cues: CaptionCue[], format: TranscriptCopyFormat): string {
  if (format === "original") {
    return cues.map((c) => c.text).join("\n");
  }
  if (format === "plain") {
    return cues.map((c) => `${c.text}${c.zh ? "\n" + c.zh : ""}`).join("\n\n");
  }
  return cues
    .map((c) => `[${formatTime(c.start)}] ${c.text}${c.zh ? "\n" + c.zh : ""}`)
    .join("\n\n");
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const ICON_CAPTIONS = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="14" x="3" y="5" rx="2" ry="2"/><path d="M7 15h4M15 15h2M7 11h2M13 11h4"/></svg>`;
const ICON_FEATHER = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><line x1="16" y1="8" x2="2" y2="22"/><line x1="17.5" y1="15" x2="9" y2="15"/></svg>`;
const ICON_COPY = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
const ICON_CHECK = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
const ICON_CHEVRON = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`;
const ICON_CLOSE = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;

export interface TranscriptPanelCallbacks {
  onSeek: (sec: number) => void;
  onWordClick: (word: string, cue: CaptionCue, rect: DOMRect) => void;
  onOpenCompanion?: () => void;
  onAskCue?: (cue: CaptionCue) => void;
  onClose: () => void;
}

export class VideoTranscriptPanel {
  private host: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private openState = false;
  private cues: CaptionCue[] = [];
  private activeIdx = -1;
  private vocabMap = new Map<string, VocabIndexItem>();
  private searchQuery = "";
  private onlyVocab = false;
  private userScrolledAt = 0;
  private copyFormat: TranscriptCopyFormat = "bilingual";
  private copyState: "idle" | "copied" | "error" = "idle";
  private copyMenuOpen = false;
  private copyResetTimer: number | null = null;
  private callbacks: TranscriptPanelCallbacks;
  private readonly handleOutsideClick = (ev: Event) => {
    if (!this.copyMenuOpen || !this.shadow) return;
    const path = typeof ev.composedPath === "function" ? ev.composedPath() : [];
    const wrap = this.shadow.querySelector(".copy-split-wrap");
    if (wrap && !path.includes(wrap)) {
      this.copyMenuOpen = false;
      this.render();
    }
  };
  private readonly handleKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === "Escape" && this.copyMenuOpen) {
      ev.stopPropagation();
      this.copyMenuOpen = false;
      this.render();
    }
  };

  constructor(callbacks: TranscriptPanelCallbacks) {
    this.callbacks = callbacks;
  }

  isOpen(): boolean {
    return this.openState;
  }

  toggle(): boolean {
    if (this.openState) {
      this.close();
      return false;
    }
    this.open();
    return true;
  }

  open(): void {
    this.openState = true;
    this.ensureHost();
    document.addEventListener("pointerdown", this.handleOutsideClick, true);
    document.addEventListener("keydown", this.handleKeyDown, true);
    this.render();
  }

  close(): void {
    this.openState = false;
    this.copyMenuOpen = false;
    if (this.copyResetTimer !== null) {
      clearTimeout(this.copyResetTimer);
      this.copyResetTimer = null;
    }
    document.removeEventListener("pointerdown", this.handleOutsideClick, true);
    document.removeEventListener("keydown", this.handleKeyDown, true);
    this.host?.remove();
    this.host = null;
    this.shadow = null;
    this.callbacks.onClose();
  }

  setData(cues: CaptionCue[], vocabMap: Map<string, VocabIndexItem>): void {
    this.cues = cues;
    this.vocabMap = vocabMap;
    if (this.openState) this.render();
  }

  setActiveIndex(idx: number): void {
    if (idx === this.activeIdx) return;
    this.activeIdx = idx;
    if (!this.openState || !this.shadow) return;
    this.shadow.querySelectorAll<HTMLElement>(".cue-row").forEach((row) => {
      const rIdx = Number(row.dataset.idx);
      if (rIdx === idx) {
        row.classList.add("active");
        if (Date.now() - this.userScrolledAt > 4000) {
          row.scrollIntoView({ block: "center", behavior: "smooth" });
        }
      } else {
        row.classList.remove("active");
      }
    });
  }

  private ensureHost(): ShadowRoot {
    if (this.host && this.shadow) return this.shadow;
    const host = document.createElement("div");
    host.id = PANEL_HOST_ID;
    host.className = "sip-ext-root";
    host.style.cssText =
      "position:fixed;top:0;right:0;bottom:0;width:348px;max-width:92vw;z-index:2147483635;";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; font-family: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif; }
      .panel {
        height: 100vh; width: 100%; display: flex; flex-direction: column;
        background: #fffdf9; color: #241f1a;
        box-shadow: -1px 0 0 rgba(36, 31, 26, 0.12), -12px 0 36px rgba(20, 15, 10, 0.14);
        --tp-surface: #faf6f0;
        --tp-surface-2: #fcfaf6;
        --tp-line: rgba(36, 31, 26, 0.09);
        --tp-line-strong: rgba(36, 31, 26, 0.14);
        --tp-input-bg: #fff;
        --tp-chip-bg: #fff;
        --tp-chip-fg: #544c44;
        --tp-hover: rgba(36, 31, 26, 0.055);
        --tp-active: rgba(233, 111, 26, 0.12);
        --tp-accent-fg: #b54e0b;
        --tp-menu-bg: #fffdf9;
      }
      @media (prefers-color-scheme: dark) {
        .panel {
          background: #181715; color: #f5f2ed;
          box-shadow: -1px 0 0 rgba(255, 255, 255, 0.1), -12px 0 36px rgba(0, 0, 0, 0.45);
          --tp-surface: rgba(255, 255, 255, 0.035);
          --tp-surface-2: rgba(255, 255, 255, 0.025);
          --tp-line: rgba(255, 255, 255, 0.08);
          --tp-line-strong: rgba(255, 255, 255, 0.15);
          --tp-input-bg: rgba(255, 255, 255, 0.07);
          --tp-chip-bg: rgba(255, 255, 255, 0.07);
          --tp-chip-fg: #dfd8cf;
          --tp-hover: rgba(255, 255, 255, 0.07);
          --tp-active: rgba(233, 111, 26, 0.2);
          --tp-accent-fg: #ffad73;
          --tp-menu-bg: #23201d;
        }
      }
      .panel.dark {
        background: #181715; color: #f5f2ed;
        box-shadow: -1px 0 0 rgba(255, 255, 255, 0.1), -12px 0 36px rgba(0, 0, 0, 0.45);
        --tp-surface: rgba(255, 255, 255, 0.035);
        --tp-surface-2: rgba(255, 255, 255, 0.025);
        --tp-line: rgba(255, 255, 255, 0.08);
        --tp-line-strong: rgba(255, 255, 255, 0.15);
        --tp-input-bg: rgba(255, 255, 255, 0.07);
        --tp-chip-bg: rgba(255, 255, 255, 0.07);
        --tp-chip-fg: #dfd8cf;
        --tp-hover: rgba(255, 255, 255, 0.07);
        --tp-active: rgba(233, 111, 26, 0.2);
        --tp-accent-fg: #ffad73;
        --tp-menu-bg: #23201d;
      }
      .head {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        padding: 12px 14px; background: var(--tp-surface); border-bottom: 1px solid var(--tp-line);
      }
      .title-wrap { display: flex; align-items: center; gap: 6px; min-width: 0; }
      .title-ico { display: inline-flex; color: var(--tp-accent-fg); flex-shrink: 0; }
      .title { font-size: 14px; font-weight: 700; }
      .count { font-size: 11px; opacity: 0.58; font-variant-numeric: tabular-nums; }
      .icon-btn {
        border: none; background: transparent; color: inherit; opacity: 0.65; cursor: pointer;
        width: 26px; height: 26px; border-radius: 7px; display: inline-flex; align-items: center; justify-content: center;
        transition: background-color 0.12s ease, opacity 0.12s ease;
      }
      .icon-btn:hover { opacity: 1; background: var(--tp-hover); }
      .icon-btn:active { opacity: 0.72; }
      .primary-actions {
        display: flex; align-items: center; gap: 8px;
        padding: 9px 12px; background: var(--tp-surface-2); border-bottom: 1px solid var(--tp-line);
      }
      .btn-ai {
        flex: 1; height: 32px; padding: 0 12px; border: 0; border-radius: 9px;
        background: #e96f1a; color: #fff; font-size: 12.5px; font-weight: 600;
        display: inline-flex; align-items: center; justify-content: center; gap: 6px;
        cursor: pointer; white-space: nowrap;
        transition: background-color 0.12s ease, opacity 0.12s ease;
      }
      .btn-ai:hover { background: #d56213; }
      .btn-ai:active { opacity: 0.82; }
      .copy-split-wrap { position: relative; display: flex; flex: 1; }
      .copy-split {
        display: flex; width: 100%; height: 32px; border-radius: 9px;
        border: 1px solid var(--tp-line-strong); background: var(--tp-chip-bg);
        overflow: hidden;
      }
      .copy-main, .copy-caret {
        border: 0; background: transparent; color: var(--tp-chip-fg); cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center; gap: 5px;
        font-size: 12px; font-weight: 600; white-space: nowrap;
        transition: background-color 0.12s ease, color 0.12s ease, opacity 0.12s ease;
      }
      .copy-main { flex: 1; padding: 0 8px 0 10px; }
      .copy-caret { width: 26px; border-left: 1px solid var(--tp-line); padding: 0; }
      .copy-main:hover:not(:disabled), .copy-caret:hover:not(:disabled) { background: var(--tp-hover); }
      .copy-main:active:not(:disabled), .copy-caret:active:not(:disabled) { opacity: 0.74; }
      .copy-main:disabled, .copy-caret:disabled { opacity: 0.42; cursor: not-allowed; }
      .copy-main.copied { color: #15803d; }
      .panel.dark .copy-main.copied { color: #4ade80; }
      .copy-main.error { color: #b91c1c; }
      .panel.dark .copy-main.error { color: #f87171; }
      .copy-menu {
        position: absolute; top: calc(100% + 5px); right: 0; min-width: 168px;
        padding: 5px; border-radius: 10px;
        background: var(--tp-menu-bg); border: 1px solid var(--tp-line-strong);
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22);
        display: flex; flex-direction: column; gap: 2px; z-index: 20;
      }
      .copy-opt {
        width: 100%; border: 0; border-radius: 7px; padding: 7px 9px;
        background: transparent; color: inherit; font-size: 12px; font-weight: 500;
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        cursor: pointer; text-align: left;
        transition: background-color 0.12s ease;
      }
      .copy-opt:hover { background: var(--tp-hover); }
      .copy-opt.active { color: var(--tp-accent-fg); background: var(--tp-active); font-weight: 600; }
      .controls {
        padding: 8px 12px; display: flex; flex-direction: column; gap: 7px;
        border-bottom: 1px solid var(--tp-line); background: var(--tp-surface-2);
      }
      .search {
        width: 100%; border-radius: 8px; border: 1px solid var(--tp-line-strong);
        background: var(--tp-input-bg); color: inherit; padding: 6px 9px; font-size: 12px; outline: none;
      }
      .search:focus { border-color: rgba(233, 111, 26, 0.55); }
      .ctrl-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .chip {
        border: 1px solid var(--tp-line-strong); background: var(--tp-chip-bg); color: var(--tp-chip-fg);
        border-radius: 999px; font-size: 11px; font-weight: 600; padding: 3px 9px; cursor: pointer;
        transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
      }
      .chip:hover { background: var(--tp-hover); }
      .chip.active { background: var(--tp-active); border-color: rgba(233, 111, 26, 0.45); color: var(--tp-accent-fg); }
      .list { flex: 1; overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 4px; }
      .cue-row {
        padding: 7px 10px 8px; border-radius: 10px; cursor: pointer;
        display: flex; flex-direction: column; gap: 3px;
        transition: background-color 0.12s ease;
      }
      .cue-row:hover { background: var(--tp-hover); }
      .cue-row.active { background: var(--tp-active); }
      .cue-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 22px; }
      .time { font-size: 10.5px; font-family: ui-monospace, SFMono-Regular, monospace; color: var(--tp-accent-fg); font-weight: 600; font-variant-numeric: tabular-nums; }
      .cue-ask {
        width: 22px; height: 22px; border: 0; border-radius: 6px; padding: 0;
        background: transparent; color: var(--tp-accent-fg); cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
        opacity: 0; transition: opacity 0.12s ease, background-color 0.12s ease;
      }
      .cue-row:hover .cue-ask, .cue-row:focus-within .cue-ask, .cue-ask:focus-visible { opacity: 1; }
      .cue-ask:hover { background: rgba(233, 111, 26, 0.16); }
      .cue-ask:active { opacity: 0.72; }
      .en { font-size: 13px; line-height: 1.5; }
      .zh { font-size: 12px; line-height: 1.45; opacity: 0.74; }
      .w { border-radius: 3px; padding: 0 1px; transition: background-color 0.1s ease; }
      .w:hover { background: rgba(233, 111, 26, 0.25); }
      .w.saved { background: rgba(245, 158, 11, 0.28); font-weight: 600; }
      .empty { padding: 32px 16px; text-align: center; font-size: 12.5px; opacity: 0.6; }
    `;
    shadow.appendChild(style);
    document.documentElement.appendChild(host);
    this.host = host;
    this.shadow = shadow;
    return shadow;
  }

  private cueHasVocab(cue: CaptionCue): boolean {
    if (this.vocabMap.size === 0) return false;
    const words = cue.text.match(/[A-Za-z][A-Za-z'-]*/g) ?? [];
    return words.some((w) => this.vocabMap.has(w.toLowerCase()));
  }

  private getVisibleEntries(): Array<{ cue: CaptionCue; idx: number }> {
    const q = this.searchQuery.trim().toLowerCase();
    return this.cues
      .map((cue, idx) => ({ cue, idx }))
      .filter(({ cue }) => {
        if (this.onlyVocab && !this.cueHasVocab(cue)) return false;
        if (q) {
          return (
            cue.text.toLowerCase().includes(q) ||
            (cue.zh ?? "").toLowerCase().includes(q)
          );
        }
        return true;
      });
  }

  private async copyCues(cuesToCopy: CaptionCue[]): Promise<void> {
    if (cuesToCopy.length === 0) return;
    const text = formatTranscriptCopy(cuesToCopy, this.copyFormat);
    let ok = false;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0;";
        document.body.appendChild(ta);
        ta.select();
        ok = typeof document.execCommand === "function" && document.execCommand("copy");
        ta.remove();
      } catch {
        ok = false;
      }
    }
    this.copyState = ok ? "copied" : "error";
    if (this.copyResetTimer !== null) clearTimeout(this.copyResetTimer);
    if (this.openState) this.render();
    this.copyResetTimer = setTimeout(() => {
      this.copyState = "idle";
      this.copyResetTimer = null;
      if (this.openState) this.render();
    }, 1800) as unknown as number;
  }

  private render(): void {
    const shadow = this.ensureHost();
    const prevScrollTop = shadow.querySelector<HTMLDivElement>(".list")?.scrollTop ?? 0;
    Array.from(shadow.children).forEach((el) => {
      if (el.tagName !== "STYLE") el.remove();
    });

    const visible = this.getVisibleEntries();
    const filtered = Boolean(this.searchQuery.trim() || this.onlyVocab);
    const hasDarkAttr = document.documentElement.hasAttribute("dark");
    const copyDisabled = visible.length === 0;
    const copyLabel =
      this.copyState === "copied"
        ? "已复制"
        : this.copyState === "error"
          ? "复制失败"
          : filtered
            ? `复制字幕 (${visible.length})`
            : "复制字幕";
    const copyIcon = this.copyState === "copied" ? ICON_CHECK : ICON_COPY;
    const copyClass =
      this.copyState === "copied"
        ? "copy-main copied"
        : this.copyState === "error"
          ? "copy-main error"
          : "copy-main";

    const panel = document.createElement("div");
    panel.className = hasDarkAttr ? "panel dark" : "panel";
    panel.innerHTML = `
      <div class="head">
        <div class="title-wrap">
          <span class="title-ico">${ICON_CAPTIONS}</span>
          <span class="title">字幕时间轴</span>
          <span class="count">${visible.length}/${this.cues.length}</span>
        </div>
        <button type="button" class="icon-btn" data-act="close" aria-label="关闭字幕栏">
          ${ICON_CLOSE}
        </button>
      </div>
      <div class="primary-actions">
        ${
          this.callbacks.onOpenCompanion
            ? `<button type="button" class="btn-ai" data-act="open-companion">${ICON_FEATHER}<span>AI 伴读</span></button>`
            : ""
        }
        <div class="copy-split-wrap">
          <div class="copy-split">
            <button type="button" class="${copyClass}" data-act="copy" ${copyDisabled ? "disabled" : ""}>${copyIcon}<span>${copyLabel}</span></button>
            <button type="button" class="copy-caret" data-act="copy-menu" aria-label="选择复制格式" aria-haspopup="menu" aria-expanded="${this.copyMenuOpen}" ${copyDisabled ? "disabled" : ""}>${ICON_CHEVRON}</button>
          </div>
          ${
            this.copyMenuOpen
              ? `<div class="copy-menu" role="menu" aria-label="复制格式">
                  ${COPY_FORMAT_OPTIONS.map(
                    (opt) =>
                      `<button type="button" role="menuitemradio" aria-checked="${opt.id === this.copyFormat}" class="copy-opt ${opt.id === this.copyFormat ? "active" : ""}" data-copy-fmt="${opt.id}"><span>${opt.label}</span>${opt.id === this.copyFormat ? ICON_CHECK : ""}</button>`,
                  ).join("")}
                </div>`
              : ""
          }
        </div>
      </div>
      <div class="controls">
        <input class="search" type="search" placeholder="搜索中英文字幕…" value="${escapeHtml(this.searchQuery)}" />
        <div class="ctrl-row">
          <button type="button" class="chip ${this.onlyVocab ? "active" : ""}" data-act="vocab-filter">仅看生词句</button>
          <button type="button" class="chip" data-act="jump-active">定位当前</button>
        </div>
      </div>
      <div class="list"></div>
    `;

    const listEl = panel.querySelector<HTMLDivElement>(".list")!;
    listEl.addEventListener("scroll", () => {
      this.userScrolledAt = Date.now();
    });

    if (visible.length === 0) {
      listEl.innerHTML = `<div class="empty">${this.cues.length === 0 ? "暂未捕获到字幕轨道，请开启视频原生 CC 字幕后刷新" : "没有匹配的字幕句子"}</div>`;
    } else {
      for (const { cue, idx } of visible) {
        const row = document.createElement("div");
        row.className = idx === this.activeIdx ? "cue-row active" : "cue-row";
        row.dataset.idx = String(idx);

        const head = document.createElement("div");
        head.className = "cue-head";

        const time = document.createElement("span");
        time.className = "time";
        time.textContent = formatTime(cue.start);
        head.appendChild(time);

        if (this.callbacks.onAskCue) {
          const askBtn = document.createElement("button");
          askBtn.type = "button";
          askBtn.className = "cue-ask";
          askBtn.setAttribute("aria-label", "围绕此句问 AI");
          askBtn.innerHTML = ICON_FEATHER;
          askBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            this.close();
            this.callbacks.onAskCue?.(cue);
          });
          head.appendChild(askBtn);
        }
        row.appendChild(head);

        const en = document.createElement("div");
        en.className = "en";
        const tokens = cue.text.split(/(\s+)/);
        for (const tok of tokens) {
          if (/^\s+$/.test(tok)) {
            en.appendChild(document.createTextNode(tok));
            continue;
          }
          const clean = tok.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "");
          if (!clean) {
            en.appendChild(document.createTextNode(tok));
            continue;
          }
          const sp = document.createElement("span");
          sp.className = this.vocabMap.has(clean.toLowerCase()) ? "w saved" : "w";
          sp.textContent = tok;
          sp.addEventListener("click", (ev) => {
            ev.stopPropagation();
            this.callbacks.onWordClick(clean, cue, sp.getBoundingClientRect());
          });
          en.appendChild(sp);
        }
        row.appendChild(en);

        if (cue.zh) {
          const zh = document.createElement("div");
          zh.className = "zh";
          zh.textContent = cue.zh;
          row.appendChild(zh);
        }

        row.addEventListener("click", () => {
          this.callbacks.onSeek(cue.start);
        });
        listEl.appendChild(row);
      }
    }

    panel.querySelector("[data-act='close']")?.addEventListener("click", () => this.close());
    panel.querySelector("[data-act='open-companion']")?.addEventListener("click", () => {
      this.close();
      this.callbacks.onOpenCompanion?.();
    });
    panel.querySelector("[data-act='vocab-filter']")?.addEventListener("click", () => {
      this.onlyVocab = !this.onlyVocab;
      this.render();
    });
    panel.querySelector("[data-act='jump-active']")?.addEventListener("click", () => {
      this.userScrolledAt = 0;
      const cur = listEl.querySelector<HTMLElement>(".cue-row.active");
      cur?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
    panel.querySelector("[data-act='copy']")?.addEventListener("click", () => {
      void this.copyCues(visible.map((entry) => entry.cue));
    });
    panel.querySelector("[data-act='copy-menu']")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.copyMenuOpen = !this.copyMenuOpen;
      this.render();
    });
    panel.querySelectorAll<HTMLButtonElement>("[data-copy-fmt]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const fmt = btn.dataset.copyFmt as TranscriptCopyFormat | undefined;
        if (fmt) this.copyFormat = fmt;
        this.copyMenuOpen = false;
        void this.copyCues(visible.map((entry) => entry.cue));
      });
    });

    const search = panel.querySelector<HTMLInputElement>(".search");
    search?.addEventListener("input", () => {
      this.searchQuery = search.value;
      const pos = search.selectionStart ?? this.searchQuery.length;
      this.render();
      const nextInput = this.shadow?.querySelector<HTMLInputElement>(".search");
      if (nextInput) {
        nextInput.focus();
        nextInput.setSelectionRange(pos, pos);
      }
    });

    shadow.appendChild(panel);
    if (prevScrollTop > 0) listEl.scrollTop = prevScrollTop;
  }
}
