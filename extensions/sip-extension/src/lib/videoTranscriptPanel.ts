/**
 * [INPUT]: 视频字幕时间轴、生词索引和播放器回调。
 * [OUTPUT]: 筛选和复制字幕，定位视频时间，发起点击查词。
 * [POS]: 由字幕控制器挂载。播放和查词交还调用方。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { CaptionCue, VocabIndexItem } from "./types.ts";

const PANEL_HOST_ID = "sip-ext-transcript-panel-host";

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface TranscriptPanelCallbacks {
  onSeek: (sec: number) => void;
  onWordClick: (word: string, cue: CaptionCue, rect: DOMRect) => void;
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
  private copied = false;
  private callbacks: TranscriptPanelCallbacks;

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
    this.render();
  }

  close(): void {
    this.openState = false;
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
      * { box-sizing: border-box; font-family: "LXGW WenKai", "Noto Serif SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
      .panel {
        height: 100vh; width: 100%; display: flex; flex-direction: column;
        background: #fffdf9; color: #241f1a;
        box-shadow: -1px 0 0 rgba(36, 31, 26, 0.12), -12px 0 36px rgba(20, 15, 10, 0.14);
      }
      @media (prefers-color-scheme: dark) {
        .panel { background: #1a1815; color: #f5f2ed; border-color: rgba(255, 255, 255, 0.12); }
        .head, .controls { background: rgba(255, 255, 255, 0.03) !important; border-color: rgba(255, 255, 255, 0.08) !important; }
        .search { background: rgba(255, 255, 255, 0.07) !important; color: #f5f2ed !important; border-color: rgba(255, 255, 255, 0.12) !important; }
        .chip { background: rgba(255, 255, 255, 0.07) !important; color: #d8d0c7 !important; border-color: rgba(255, 255, 255, 0.12) !important; }
        .chip.active { background: rgba(233, 111, 26, 0.28) !important; color: #ffad73 !important; border-color: rgba(255, 173, 115, 0.5) !important; }
        .cue-row:hover { background: rgba(255, 255, 255, 0.06) !important; }
        .cue-row.active { background: rgba(233, 111, 26, 0.18) !important; }
      }
      .head {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        padding: 12px 14px; background: #faf6f0; border-bottom: 1px solid rgba(36, 31, 26, 0.08);
      }
      .title-wrap { display: flex; align-items: center; gap: 6px; min-width: 0; }
      .title { font-size: 14px; font-weight: 700; }
      .count { font-size: 11px; opacity: 0.6; }
      .icon-btn {
        border: none; background: transparent; color: inherit; opacity: 0.65; cursor: pointer;
        width: 26px; height: 26px; border-radius: 7px; display: inline-flex; align-items: center; justify-content: center;
        transition: background-color 0.12s ease, opacity 0.12s ease;
      }
      .icon-btn:hover { opacity: 1; background: rgba(36, 31, 26, 0.07); }
      .controls {
        padding: 9px 12px; display: flex; flex-direction: column; gap: 7px;
        border-bottom: 1px solid rgba(36, 31, 26, 0.08); background: #fcfaf6;
      }
      .search {
        width: 100%; border-radius: 8px; border: 1px solid rgba(36, 31, 26, 0.12);
        background: #fff; color: inherit; padding: 6px 9px; font-size: 12px; outline: none;
      }
      .search:focus { border-color: rgba(233, 111, 26, 0.55); }
      .ctrl-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .chip {
        border: 1px solid rgba(36, 31, 26, 0.12); background: #fff; color: #544c44;
        border-radius: 999px; font-size: 11px; font-weight: 600; padding: 3px 9px; cursor: pointer;
        transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
      }
      .chip:hover { background: #fff2e4; }
      .chip.active { background: rgba(233, 111, 26, 0.14); border-color: rgba(233, 111, 26, 0.45); color: #b54e0b; }
      .list { flex: 1; overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 4px; }
      .cue-row {
        padding: 8px 10px; border-radius: 10px; cursor: pointer;
        display: flex; flex-direction: column; gap: 3px;
        transition: background-color 0.12s ease;
      }
      .cue-row:hover { background: rgba(36, 31, 26, 0.045); }
      .cue-row.active { background: rgba(233, 111, 26, 0.11); }
      .time { font-size: 10.5px; font-family: ui-monospace, SFMono-Regular, monospace; color: #b54e0b; font-weight: 600; }
      .en { font-size: 13px; line-height: 1.5; }
      .zh { font-size: 12px; line-height: 1.45; opacity: 0.72; }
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

  private render(): void {
    const shadow = this.ensureHost();
    Array.from(shadow.children).forEach((el) => {
      if (el.tagName !== "STYLE") el.remove();
    });

    const q = this.searchQuery.trim().toLowerCase();
    const visible = this.cues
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

    const panel = document.createElement("div");
    panel.className = "panel";
    panel.innerHTML = `
      <div class="head">
        <div class="title-wrap">
          <span class="title">双语字幕时间轴</span>
          <span class="count">${visible.length}/${this.cues.length}</span>
        </div>
        <button type="button" class="icon-btn" data-act="close" aria-label="关闭字幕栏">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>
      <div class="controls">
        <input class="search" type="search" placeholder="搜索中英文字幕…" value="${escapeHtml(this.searchQuery)}" />
        <div class="ctrl-row">
          <button type="button" class="chip ${this.onlyVocab ? "active" : ""}" data-act="vocab-filter">仅看生词句</button>
          <div style="display:flex;gap:5px;">
            <button type="button" class="chip" data-act="jump-active">定位当前</button>
            <button type="button" class="chip" data-act="copy">${this.copied ? "已复制" : "复制文稿"}</button>
          </div>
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

        const time = document.createElement("span");
        time.className = "time";
        time.textContent = formatTime(cue.start);
        row.appendChild(time);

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
    panel.querySelector("[data-act='vocab-filter']")?.addEventListener("click", () => {
      this.onlyVocab = !this.onlyVocab;
      this.render();
    });
    panel.querySelector("[data-act='jump-active']")?.addEventListener("click", () => {
      this.userScrolledAt = 0;
      const cur = listEl.querySelector<HTMLElement>(".cue-row.active");
      cur?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
    panel.querySelector("[data-act='copy']")?.addEventListener("click", async () => {
      const text = this.cues
        .map((c) => `[${formatTime(c.start)}] ${c.text}${c.zh ? "\n" + c.zh : ""}`)
        .join("\n\n");
      try {
        await navigator.clipboard.writeText(text);
        this.copied = true;
        this.render();
        window.setTimeout(() => {
          this.copied = false;
          if (this.openState) this.render();
        }, 1800);
      } catch {
        // ignore clipboard error
      }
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
  }
}
