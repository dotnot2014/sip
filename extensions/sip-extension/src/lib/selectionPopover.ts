/**
 * [INPUT]: 原文和译文选区、卡片模板、多引擎并行勾选与 Sip 学习服务。
 * [OUTPUT]: 在同一卡片内联朗读（不再弹出悬浮窗）。支持单行折叠原文点击展开、Bob 式多引擎勾选并行对照与选用，以及快速追问并将原文、译文与问题一并交给侧边栏/抽屉。复制、划线和重试使用选用结果。
 * [POS]: 网页与字幕共用的选区卡控制器，负责焦点、菜单关闭、并行请求、内联朗读与追问交接。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { speakEnglishWithBestVoice } from "./companionPresentation.ts";
import { createInlineTtsPlayer } from "./inlineTtsPlayer.ts";
import { lookupOfflineDict } from "./standalone/dict.ts";
import type { TranslatedSelection } from "./selectionAnchor.ts";
import { SELECTION_ENGINE_LABELS, type SelectionEngineChoice } from "./selectionEngineChoice.ts";
import { bindSavedEdits } from "./selectionSavedEdits.ts";
import {
  computePopoverPosition,
  currentTranslation,
  lookupTextResult,
  POPOVER_FONT_SCALES,
  selectionLookup,
  isShortEnglishTerm,
  makeHighlightExternalId,
  type CardUiState,
  type EngineLookupSlot,
  type PopoverOpenOptions,
} from "./selectionPopoverModel.ts";
import { lookupCardView, replacePopoverCardHtml, SELECTION_POPOVER_CSS, translatedCardHtml } from "./selectionPopoverView.ts";
import { loadSettings, saveSettings, sendBgMessage } from "./storage.ts";
import { normalizeSelectionToolbarItems } from "./types.ts";
import type {
  BridgeStatus,
  LookupResponse,
  PopoverFontSize,
  SelectionAskPayload,
  SelectionToolbarAction,
  SentenceAnalysisResponse,
  TranslateEngine,
  WebHighlightItem,
  WordAtlasData,
  WordMemoryTipsResponse,
} from "./types.ts";
import { normalizeSelectionTranslateEngine } from "./types.ts";
import { extractPhraseCandidates } from "./vocabHighlighter.ts";

export { computePopoverPosition, makeHighlightExternalId } from "./selectionPopoverModel.ts";
export type { PopoverOpenOptions, RectBox } from "./selectionPopoverModel.ts";

const POPOVER_HOST_ID = "sip-ext-popover-host";

const LOOKUP_CACHE_MAX = 300;
const LOOKUP_CACHE_TTL_MS = 30 * 60_000;
const ATLAS_CACHE_MAX = 500;
const ATLAS_CACHE_TTL_MS = 24 * 60 * 60_000;
const ATLAS_MISS_TTL_MS = 10 * 60_000;
const AUDIO_CACHE_MAX = 200;

interface CacheEntry<T> {
  ts: number;
  ttl: number;
  value: T;
}

const lookupCache = new Map<string, CacheEntry<LookupResponse>>();
const atlasCache = new Map<string, CacheEntry<WordAtlasData | null>>();
const audioUrlCache = new Map<string, string>();
const prefetchInflight = new Set<string>();

function lruGet<T>(map: Map<string, CacheEntry<T>>, key: string): T | undefined {
  const entry = map.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.ts > entry.ttl) {
    map.delete(key);
    return undefined;
  }
  map.delete(key);
  map.set(key, entry);
  return entry.value;
}

function lruSet<T>(map: Map<string, CacheEntry<T>>, key: string, value: T, max: number, ttl: number): void {
  map.delete(key);
  map.set(key, { ts: Date.now(), ttl, value });
  if (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function audioLruGet(key: string): string | undefined {
  const v = audioUrlCache.get(key);
  if (v === undefined) return undefined;
  audioUrlCache.delete(key);
  audioUrlCache.set(key, v);
  return v;
}

function audioLruSet(key: string, dataUrl: string): void {
  audioUrlCache.delete(key);
  audioUrlCache.set(key, dataUrl);
  if (audioUrlCache.size > AUDIO_CACHE_MAX) {
    const oldest = audioUrlCache.keys().next().value;
    if (oldest !== undefined) audioUrlCache.delete(oldest);
  }
}

function makeLookupCacheKey(opts: PopoverOpenOptions, engine: TranslateEngine): string {
  const textNorm = opts.text.trim().toLowerCase().replace(/\s+/g, " ");
  const target = opts.targetLang ?? "zh-CN";
  const isTerm = isShortEnglishTerm(opts.text);
  // 单词在非 AI 引擎下跨句子复用缓存；AI 或长句携带简短语境摘要以保准确
  const sentPart = (!isTerm || engine === "ai")
    ? (opts.sentence ?? "").trim().toLowerCase().replace(/\s+/g, " ").slice(0, 120)
    : "";
  return `${engine}\0${target}\0${textNorm}\0${sentPart}`;
}

function invalidateWordLookupCache(word: string): void {
  const needle = `\0${word.trim().toLowerCase().replace(/\s+/g, " ")}\0`;
  for (const key of lookupCache.keys()) {
    if (key.includes(needle)) lookupCache.delete(key);
  }
}

export function clearSelectionPopoverCaches(): void {
  lookupCache.clear();
  atlasCache.clear();
  audioUrlCache.clear();
  prefetchInflight.clear();
}

function speakText(text: string, lang = "en-US"): void {
  const accent = /en-gb/i.test(lang) ? "uk" : "us";
  speakEnglishWithBestVoice(text, accent);
}

export class SelectionPopover {
  private host: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private cardEl: HTMLDivElement | null = null;
  private currentOpts: PopoverOpenOptions | null = null;
  private currentData: LookupResponse | null = null;
  private cardState: CardUiState = { loading: false };
  private activeAudio: HTMLAudioElement | null = null;
  private requestSeq = 0;
  private copiedTimer: number | undefined;
  private pillDismissTimer: number | undefined;
  private engineSeqs = new Map<TranslateEngine, number>();
  private readonly ttsPlayer = createInlineTtsPlayer((tts) => {
    this.cardState = { ...this.cardState, tts };
    if (this.cardEl && this.currentOpts) this.renderCard(this.cardEl);
  });
  private openedUrl = "";
  private previousFocus: HTMLElement | null = null;
  private pinned = false;
  private fontSize: PopoverFontSize = "md";
  private fontSizeLoaded = false;
  private customPos: { left: number; top: number } | null = null;
  private cleanupDrag: (() => void) | null = null;
  private readonly engineChoice: SelectionEngineChoice;

  constructor(engineChoice: SelectionEngineChoice) {
    this.engineChoice = engineChoice;
    document.addEventListener(
      "mousedown",
      (ev) => {
        if (!this.host) return;
        if (this.pinned && this.cardEl) return;
        const path = ev.composedPath();
        if (!path.includes(this.host)) {
          this.hide();
        }
      },
      true,
    );
    window.addEventListener("blur", () => {
      if (!this.host || this.pinned) return;
      if (document.activeElement instanceof HTMLIFrameElement) {
        this.hide();
      }
    });
    // 卡片聚焦或正文无控件焦点时处理与卡片有关的按键。
    window.addEventListener("keydown", (ev) => {
      const card = this.cardEl;
      const active = this.shadow?.activeElement;
      const opts = this.currentOpts;
      const pageFocus = document.activeElement;
      const pageAtRest = !pageFocus || pageFocus === document.body || pageFocus === document.documentElement;
      if (!card && this.host && ev.key === "Escape" && !ev.isComposing && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        this.hide();
        return;
      }
      if (!card || !opts || (active ? !card.contains(active) : !pageAtRest) || ev.isComposing) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      const key = ev.key.toLowerCase();
      if (key === "escape") {
        ev.preventDefault();
        ev.stopPropagation();
        const state = this.cardState;
        if (state.engineMenuOpen) {
          this.cardState = { ...state, engineMenuOpen: false };
          this.renderCard(card);
          card.querySelector<HTMLButtonElement>("[data-act='toggle-engine-menu']")?.focus();
          return;
        }
        if (state.savedHighlight && state.hlNote?.trim() !== (state.persistedHlNote ?? "")) {
          state.noteSavedMsg = "批注尚未保存。按 Enter 保存。";
          this.renderCard(card);
          card.querySelector<HTMLInputElement>("[data-role='quick-note']")?.focus();
        } else {
          this.hide();
        }
        return;
      }
      if (active instanceof HTMLInputElement) {
        if (key === "enter") {
          ev.preventDefault();
          ev.stopPropagation();
          if (active.dataset.role === "quick-followup") {
            card.querySelector<HTMLButtonElement>("[data-act='followup-send']")?.click();
          } else {
            card.querySelector<HTMLButtonElement>("[data-act='save-note']")?.click();
          }
        } else if (ev.key.length === 1) {
          ev.stopPropagation();
        }
        return;
      }
      if (ev.repeat) return;
      const translated = opts.translatedSelection;
      const isTerm = !translated && isShortEnglishTerm(opts.text);
      const canSave = translated
        ? translated.kind === "paragraph"
        : !isTerm && this.currentData && !this.currentData.offline && !this.cardState.loading;
      let action: (() => void) | undefined;
      if (key === "h" && canSave && !this.cardState.saved) {
        action = () => void this.saveHighlightAction(card);
      } else if (key === "s" && isTerm && this.currentData?.ok && !this.cardState.saved) {
        action = () => card.querySelector<HTMLButtonElement>("[data-act='save-vocab']")?.click();
      } else if (key === "c") {
        action = () => card.querySelector<HTMLButtonElement>("[data-act='copy']")?.click();
      } else if (key === "a" && isTerm) {
        action = () => speakText(opts.text);
      }
      if (!action) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (!active) card.focus({ preventScroll: true });
      action();
    }, true);
    window.addEventListener("resize", () => {
      if (this.cardEl && this.currentOpts) {
        this.reposition(this.cardEl, this.currentOpts.rect);
      }
    });
  }

  isOpen(): boolean {
    return Boolean(this.host?.isConnected);
  }

  currentText(): string {
    return (this.currentOpts?.text ?? "").trim();
  }

  private ensureHost(): ShadowRoot {
    if (this.host && this.shadow) return this.shadow;
    const host = document.createElement("div");
    host.id = POPOVER_HOST_ID;
    host.className = "sip-ext-root";
    host.style.cssText = "position:fixed;top:0;left:0;z-index:2147483647;pointer-events:none;";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = SELECTION_POPOVER_CSS;
    shadow.appendChild(style);
    document.documentElement.appendChild(host);
    this.host = host;
    this.shadow = shadow;
    return shadow;
  }

  private clearContent(): void {
    clearTimeout(this.pillDismissTimer);
    this.pillDismissTimer = undefined;
    if (!this.shadow) return;
    this.cardEl = null;
    Array.from(this.shadow.children).forEach((el) => {
      if (el.tagName !== "STYLE") el.remove();
    });
  }

  private stopAudio(): void {
    this.ttsPlayer.stop();
    if (this.activeAudio) {
      try {
        this.activeAudio.pause();
      } catch {
        // ignore
      }
      this.activeAudio = null;
    }
  }

  showTriggerPill(opts: PopoverOpenOptions): void {
    const shadow = this.ensureHost();
    this.clearContent();
    this.currentOpts = opts;
    this.openedUrl = location.href;
    const pill = document.createElement("div");
    pill.className = "pill";
    pill.setAttribute("role", "toolbar");
    pill.setAttribute("aria-label", "选区操作");
    const canQuickHighlight = opts.translatedSelection?.kind !== "unavailable";
    const translateLabel = opts.translatedSelection ? "摘录" : "翻译";
    const icons: Record<SelectionToolbarAction, string> = {
      highlight: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/></svg>`,
      translate: opts.translatedSelection
        ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>`
        : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>`,
      ask: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
      "search-sip": `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7.5"/><path d="m20.5 20.5-4.2-4.2"/></svg>`,
      "search-web": `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19"/><path d="M12 2.5a14.5 14.5 0 0 1 3.8 9.5 14.5 14.5 0 0 1-3.8 9.5 14.5 14.5 0 0 1-3.8-9.5 14.5 14.5 0 0 1 3.8-9.5z"/></svg>`,
      copy: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
    };
    const labels: Record<SelectionToolbarAction, string> = {
      highlight: "划线",
      translate: translateLabel,
      ask: "AI 问答",
      "search-sip": "搜 Sip",
      "search-web": "搜谷歌",
      copy: "复制",
    };
    const requested = normalizeSelectionToolbarItems(opts.toolbarItems);
    const items = requested.filter((id) => id !== "highlight" || canQuickHighlight);
    const finalItems: SelectionToolbarAction[] = items.length > 0 ? items : ["translate"];
    pill.innerHTML = finalItems
      .map(
        (id) =>
          `<button type="button" class="pill-btn" data-pill-act="${id}">${icons[id]}<span>${labels[id]}</span></button>`,
      )
      .join(`<span class="pill-sep" aria-hidden="true"></span>`);
    const placePill = (width: number, height: number) => {
      const pos = computePopoverPosition(
        opts.rect,
        { width, height },
        { width: window.innerWidth, height: window.innerHeight },
        8,
        8,
      );
      pill.style.left = `${pos.left}px`;
      pill.style.top = `${pos.top}px`;
    };
    placePill(Math.max(92, finalItems.length * 76), 34);
    // Preserve native text selection when pressing trigger pill buttons, while allowing note input focus
    pill.addEventListener("mousedown", (ev) => {
      const target = ev.target as HTMLElement | null;
      if (target && !(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
        ev.preventDefault();
      }
    });
    pill.querySelector("[data-pill-act='highlight']")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void this.quickHighlightFromPill(pill, opts, placePill);
    });
    pill.querySelector("[data-pill-act='ask']")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const quote = opts.text;
      const ask = opts.onAskSelection;
      this.hide();
      ask?.(quote);
    });
    pill.querySelector("[data-pill-act='search-sip']")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const query = opts.text.trim();
      const onSearchSip = opts.onSearchSip;
      this.hide();
      onSearchSip?.(query);
    });
    pill.querySelector("[data-pill-act='search-web']")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const query = opts.text.trim();
      if (query) {
        window.open(`https://www.google.com/search?q=${encodeURIComponent(query)}`, "_blank", "noopener,noreferrer");
      }
      this.hide();
    });
    pill.querySelector<HTMLButtonElement>("[data-pill-act='copy']")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const btn = ev.currentTarget as HTMLButtonElement;
      const span = btn.querySelector("span");
      void navigator.clipboard?.writeText(opts.text).then(
        () => {
          if (span) span.textContent = "已复制";
          clearTimeout(this.pillDismissTimer);
          this.pillDismissTimer = window.setTimeout(() => this.hide(), 850);
        },
        () => {
          if (span) span.textContent = "复制失败";
        },
      );
    });
    // Hover prefetch on translate button so opening card feels instant
    const trPillBtn = pill.querySelector("[data-pill-act='translate']");
    let prefetched = false;
    trPillBtn?.addEventListener("pointerenter", () => {
      if (prefetched) return;
      prefetched = true;
      this.prefetchLookup(opts);
    });
    trPillBtn?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void this.open(opts);
    });
    shadow.appendChild(pill);
    if (pill.offsetWidth > 0 && pill.offsetHeight > 0) {
      placePill(pill.offsetWidth, pill.offsetHeight);
    }
  }

  private async quickHighlightFromPill(
    pill: HTMLElement,
    opts: PopoverOpenOptions,
    placePill: (width: number, height: number) => void,
  ): Promise<void> {
    if (this.currentOpts !== opts || !pill.isConnected) return;
    clearTimeout(this.pillDismissTimer);
    this.pillDismissTimer = undefined;
    const paragraph = opts.translatedSelection;
    if (paragraph?.kind === "unavailable") return;
    if (paragraph && !paragraph.isCurrent()) {
      pill.className = "pill hl-dock";
      pill.innerHTML = `<div class="hl-dock-row"><span class="hl-dock-msg err">原文或译文已更新，请重新选择</span><button type="button" class="hl-dock-btn" data-hl-act="close">关闭</button></div>`;
      pill.querySelector("[data-hl-act='close']")?.addEventListener("click", () => this.hide());
      placePill(pill.offsetWidth || 260, pill.offsetHeight || 38);
      return;
    }

    const hlBtn = pill.querySelector<HTMLButtonElement>("[data-pill-act='highlight']");
    if (hlBtn) {
      hlBtn.disabled = true;
      hlBtn.textContent = "保存中…";
    }

    const original = paragraph?.original ?? opts.text;
    const quoteZh = paragraph?.translation ?? "";
    const prefix = paragraph?.prefix ?? opts.prefix ?? "";
    const suffix = paragraph?.suffix ?? opts.suffix ?? "";
    const sourceUrl = opts.sourceUrl || location.href;
    const openedUrl = this.openedUrl;
    const anchorJson = JSON.stringify({
      quote: { exact: original, prefix, suffix },
      ...(paragraph
        ? { excerptScope: "paragraph", sourceLanguage: paragraph.sourceLanguage, translationLanguage: opts.targetLang }
        : { sentence: opts.sentence ?? "" }),
    });
    const externalId = makeHighlightExternalId(
      sourceUrl,
      original,
      prefix,
      suffix,
      opts.timestampSec,
      paragraph?.translation,
    );

    const showError = (msg: string) => {
      if (this.currentOpts !== opts || !pill.isConnected) return;
      pill.className = "pill hl-dock";
      pill.innerHTML = `<div class="hl-dock-row"><span class="hl-dock-msg err" role="alert"></span><button type="button" class="hl-dock-btn" data-hl-act="retry">重试</button><button type="button" class="hl-dock-btn" data-hl-act="close">关闭</button></div>`;
      const msgEl = pill.querySelector<HTMLElement>(".hl-dock-msg");
      if (msgEl) msgEl.textContent = msg;
      pill.querySelector("[data-hl-act='retry']")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void this.quickHighlightFromPill(pill, opts, placePill);
      });
      pill.querySelector("[data-hl-act='close']")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.hide();
      });
      placePill(pill.offsetWidth || 280, pill.offsetHeight || 38);
    };

    try {
      const res = await sendBgMessage<{ ok?: boolean; highlight?: WebHighlightItem; error?: string }>({
        type: "SIP_HIGHLIGHT_ADD",
        quoteOrig: original,
        quoteZh,
        note: "",
        sourceKind: !paragraph && ["youtube", "bilibili", "netflix"].includes(opts.sourceKind ?? "")
          ? "media"
          : "article",
        sourceTitle: opts.sourceTitle || document.title,
        sourceAuthor: location.hostname,
        sourceUrl,
        timestampSec: opts.timestampSec,
        color: "amber",
        tags: [quoteZh ? "双语摘录" : "原文摘录"],
        externalId,
        anchorJson,
      });
      if (this.currentOpts !== opts || location.href !== openedUrl || !pill.isConnected) return;
      if (!res?.ok) {
        showError(res?.error || "未能保存划线，请确认 Sip 已启动");
        return;
      }

      const savedItem: WebHighlightItem = res.highlight ?? {
        id: externalId,
        externalId,
        quoteOrig: original,
        quoteZh,
        note: "",
        color: "amber",
        sourceUrl,
        sourceTitle: opts.sourceTitle || document.title,
        anchorJson,
      };
      opts.onHighlightAdded?.(savedItem);
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // ignore selection clearing errors
      }

      let noteEngaged = false;
      let savingNote = false;
      let undoing = false;
      let hovered = false;

      const checkIcon = `<svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
      const penIcon = `<svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>`;

      pill.className = "pill hl-dock";
      pill.setAttribute("role", "dialog");
      pill.setAttribute("aria-label", "已划线");
      pill.innerHTML = `
        <div class="hl-dock-row">
          <span class="hl-dock-status" role="status">${checkIcon}<span>已划线</span></span>
          <span class="pill-sep" aria-hidden="true"></span>
          <button type="button" class="pill-btn" data-hl-act="toggle-note">${penIcon}<span>写点想法</span></button>
          <span class="pill-sep" aria-hidden="true"></span>
          <button type="button" class="hl-dock-btn" data-hl-act="undo">撤销</button>
        </div>
        <div class="hl-dock-note">
          <input type="text" class="pill-note-input" data-role="pill-hl-note" aria-label="想法与批注" placeholder="写一句想法或批注… (Enter 保存)" />
          <button type="button" class="pill-note-save" data-hl-act="save-note">保存</button>
        </div>
        <div class="hl-dock-msg" role="status" hidden></div>
      `;

      const noteBox = pill.querySelector<HTMLElement>(".hl-dock-note")!;
      const noteInput = pill.querySelector<HTMLInputElement>("[data-role='pill-hl-note']")!;
      const saveBtn = pill.querySelector<HTMLButtonElement>("[data-hl-act='save-note']")!;
      const undoBtn = pill.querySelector<HTMLButtonElement>("[data-hl-act='undo']")!;
      const msgEl = pill.querySelector<HTMLElement>(".hl-dock-msg")!;

      const isNoteActive = () =>
        noteEngaged ||
        this.shadow?.activeElement === noteInput ||
        noteInput.value.trim().length > 0;

      const scheduleAutoHide = (ms = 3600) => {
        clearTimeout(this.pillDismissTimer);
        this.pillDismissTimer = undefined;
        if (isNoteActive() || hovered || savingNote || undoing) return;
        this.pillDismissTimer = window.setTimeout(() => {
          if (this.currentOpts === opts && !isNoteActive() && !hovered && !savingNote && !undoing) {
            this.hide();
          }
        }, ms);
      };

      const engageNote = () => {
        noteEngaged = true;
        clearTimeout(this.pillDismissTimer);
        this.pillDismissTimer = undefined;
      };

      const repositionDock = () => {
        if (pill.offsetWidth > 0 && pill.offsetHeight > 0) {
          placePill(pill.offsetWidth, pill.offsetHeight);
        } else {
          placePill(336, noteBox.hidden ? 40 : 78);
        }
      };
      repositionDock();

      const showDockMsg = (text: string, isErr = false) => {
        msgEl.textContent = text;
        msgEl.className = isErr ? "hl-dock-msg err" : "hl-dock-msg ok";
        msgEl.hidden = false;
        repositionDock();
      };

      pill.addEventListener("mouseenter", () => {
        hovered = true;
        clearTimeout(this.pillDismissTimer);
        this.pillDismissTimer = undefined;
      });
      pill.addEventListener("mouseleave", () => {
        hovered = false;
        if (!isNoteActive()) scheduleAutoHide(2200);
      });

      noteInput.addEventListener("mousedown", () => {
        engageNote();
      });
      noteInput.addEventListener("focus", () => {
        engageNote();
      });
      noteInput.addEventListener("input", () => {
        engageNote();
      });

      const saveNote = async () => {
        if (savingNote || undoing) return;
        const note = noteInput.value.trim();
        if (!note) {
          this.hide();
          return;
        }
        savingNote = true;
        saveBtn.disabled = true;
        saveBtn.textContent = "保存中…";
        try {
          const upd = await sendBgMessage<{ ok?: boolean; error?: string }>({
            type: "SIP_HIGHLIGHT_UPDATE",
            id: savedItem.id,
            note,
          });
          if (this.currentOpts !== opts || !pill.isConnected) return;
          if (upd?.ok) {
            savedItem.note = note;
            opts.onHighlightAdded?.({ ...savedItem, note });
            noteBox.hidden = true;
            noteInput.value = "";
            noteEngaged = false;
            hovered = false;
            savingNote = false;
            showDockMsg("已存入 Sip 笔记");
            scheduleAutoHide(1100);
          } else {
            savingNote = false;
            saveBtn.disabled = false;
            saveBtn.textContent = "保存";
            showDockMsg(upd?.error || "批注保存失败，请重试", true);
          }
        } catch {
          if (this.currentOpts !== opts || !pill.isConnected) return;
          savingNote = false;
          saveBtn.disabled = false;
          saveBtn.textContent = "保存";
          showDockMsg("批注保存失败，请重试", true);
        }
      };

      pill.querySelector("[data-hl-act='toggle-note']")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        engageNote();
        noteBox.hidden = false;
        noteInput.value = noteInput.value || (savedItem.note ?? "");
        repositionDock();
        noteInput.focus({ preventScroll: true });
      });

      noteInput.addEventListener("keydown", (ev) => {
        if (ev.isComposing) return;
        if (ev.key === "Enter") {
          ev.preventDefault();
          ev.stopPropagation();
          void saveNote();
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          this.hide();
        } else if (ev.key.length === 1) {
          ev.stopPropagation();
        }
      });

      saveBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void saveNote();
      });

      undoBtn.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        if (undoing || savingNote) return;
        undoing = true;
        undoBtn.disabled = true;
        undoBtn.textContent = "撤销中…";
        try {
          const del = await sendBgMessage<{ ok?: boolean; error?: string }>({
            type: "SIP_HIGHLIGHT_DELETE",
            id: savedItem.id,
          });
          if (this.currentOpts !== opts || !pill.isConnected) return;
          if (del?.ok) {
            opts.onHighlightRemoved?.(savedItem.id);
            this.hide();
          } else {
            undoing = false;
            undoBtn.disabled = false;
            undoBtn.textContent = "撤销";
            showDockMsg(del?.error || "撤销失败，请重试", true);
          }
        } catch {
          if (this.currentOpts !== opts || !pill.isConnected) return;
          undoing = false;
          undoBtn.disabled = false;
          undoBtn.textContent = "撤销";
          showDockMsg("撤销失败，请重试", true);
        }
      });

      scheduleAutoHide(3600);
    } catch {
      showError("未能保存划线，请确认 Sip 已启动");
    }
  }

  async open(opts: PopoverOpenOptions): Promise<void> {
    const keepPinned = this.pinned && Boolean(this.cardEl);
    const keepPos = keepPinned
      ? this.customPos ?? (this.cardEl ? { left: this.cardEl.offsetLeft, top: this.cardEl.offsetTop } : null)
      : null;
    this.cleanupDrag?.();
    this.cleanupDrag = null;
    const focused = document.activeElement;
    if (focused !== this.host) this.previousFocus = focused instanceof HTMLElement ? focused : null;
    this.stopAudio();
    this.requestSeq += 1;
    this.engineSeqs.clear();
    clearTimeout(this.copiedTimer);
    this.currentOpts = opts;
    this.openedUrl = location.href;
    this.engineChoice.begin();
    this.currentData = null;
    this.pinned = keepPinned;
    this.customPos = keepPos;
    const isTerm = !opts.translatedSelection && isShortEnglishTerm(opts.text);
    const activeEngines = this.engineChoice.activeEngines;
    const instantDict = isTerm ? lookupOfflineDict(opts.text) : null;
    const cachedAtlas = isTerm ? lruGet(atlasCache, opts.text.trim().toLowerCase()) : undefined;
    const engineResults: Partial<Record<TranslateEngine, EngineLookupSlot>> = {};
    let firstCachedData: LookupResponse | null = null;
    for (const eng of activeEngines) {
      const cached = !opts.translatedSelection ? lruGet(lookupCache, makeLookupCacheKey(opts, eng)) : undefined;
      if (cached && !firstCachedData) firstCachedData = cached;
      engineResults[eng] = { engine: eng, loading: !opts.translatedSelection && !cached, data: cached ?? null };
    }
    const primaryEng = activeEngines[0];
    const primaryCached = primaryEng ? engineResults[primaryEng]?.data ?? null : null;
    this.currentData = primaryCached ?? firstCachedData;
    if (!this.fontSizeLoaded) {
      this.fontSizeLoaded = true;
      void loadSettings()
        .then((s) => {
          const next = s.popoverFontSize ?? "md";
          if (next !== this.fontSize) {
            this.fontSize = next;
            if (this.cardEl && this.currentOpts) {
              this.cardState = { ...this.cardState, fontSize: this.fontSize };
              this.renderCard(this.cardEl);
            }
          }
        })
        .catch(() => {});
    }
    this.cardState = {
      loading: !opts.translatedSelection && !primaryCached,
      atlas: cachedAtlas ?? null,
      atlasLoading: isTerm && cachedAtlas === undefined,
      instantDict: instantDict
        ? { lemma: instantDict.lemma, ipa: instantDict.ipa, meaning: instantDict.meaning, tagLabel: instantDict.tagLabel }
        : null,
      origExpanded: false,
      engineResults,
      preferredEngine: primaryEng,
      copiedEngine: null,
      tts: { status: "idle", currentIndex: 0, total: 0 },
      hlColor: "amber",
      pinned: this.pinned,
      fontSize: this.fontSize,
    };
    const shadow = this.ensureHost();
    this.clearContent();

    const card = document.createElement("div");
    card.className = "card";
    card.tabIndex = -1;
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", opts.translatedSelection ? "保存双语段落" : "Sip 语境查词与高亮");
    // Prevent non-input button clicks from collapsing the user's text selection
    card.addEventListener("mousedown", (ev) => {
      const target = ev.target as HTMLElement | null;
      if (target && !(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
        ev.preventDefault();
      }
    });
    card.addEventListener("click", (ev) => {
      if (!this.cardState.engineMenuOpen) return;
      const target = ev.target as HTMLElement | null;
      if (target?.closest(".engine-menu, [data-act='toggle-engine-menu'], [data-engine]")) return;
      this.cardState = { ...this.cardState, engineMenuOpen: false };
      this.renderCard(card);
    });
    // Header drag handle (keeps text selection intact & preserves custom position)
    card.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      const target = ev.target as HTMLElement | null;
      if (!target?.closest(".head")) return;
      if (target.closest("[data-no-drag], button, input, textarea, a")) return;
      ev.preventDefault();
      const startX = ev.clientX;
      const startY = ev.clientY;
      const startLeft = card.offsetLeft;
      const startTop = card.offsetTop;
      card.classList.add("dragging");
      const onMove = (moveEv: PointerEvent) => {
        const fallbackW = card.classList.contains("card-term") ? 432 : 380;
        const w = card.offsetWidth || Math.min(fallbackW, window.innerWidth - 20);
        const h = card.offsetHeight || 220;
        const maxLeft = Math.max(10, window.innerWidth - w - 10);
        const maxTop = Math.max(10, window.innerHeight - h - 10);
        const left = Math.min(maxLeft, Math.max(10, startLeft + moveEv.clientX - startX));
        const top = Math.min(maxTop, Math.max(10, startTop + moveEv.clientY - startY));
        this.customPos = { left, top };
        card.style.left = `${left}px`;
        card.style.top = `${top}px`;
      };
      const onEnd = () => {
        card.classList.remove("dragging");
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
        this.cleanupDrag = null;
      };
      this.cleanupDrag?.();
      this.cleanupDrag = onEnd;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
    });
    // Prevent scroll-through to underlying page while respecting nested scrollers
    card.addEventListener(
      "wheel",
      (ev) => {
        const body = card.querySelector<HTMLElement>(".body");
        if (!body) return;
        const path = ev.composedPath();
        if (!path.includes(body)) return;
        for (const node of path) {
          if (node === body) break;
          if (node instanceof HTMLElement && node.scrollHeight > node.clientHeight) {
            const ov = getComputedStyle(node).overflowY;
            if (ov === "auto" || ov === "scroll" || ov === "overlay") {
              const room = ev.deltaY < 0
                ? node.scrollTop > 0
                : node.scrollTop + node.clientHeight < node.scrollHeight - 1;
              if (room) return;
            }
          }
        }
        const atTop = ev.deltaY < 0 && body.scrollTop <= 0;
        const atBottom = ev.deltaY > 0 && body.scrollTop + body.clientHeight >= body.scrollHeight - 1;
        if (atTop || atBottom) {
          ev.preventDefault();
          ev.stopPropagation();
        }
      },
      { passive: false },
    );
    shadow.appendChild(card);
    this.cardEl = card;

    this.renderCard(card);
    card.focus({ preventScroll: true });
    if (!opts.translatedSelection) await this.fetchLookup(card, opts, false);
  }

  private prefetchLookup(opts: PopoverOpenOptions): void {
    if (opts.translatedSelection) return;
    const isTerm = isShortEnglishTerm(opts.text);
    if (isTerm) {
      const aKey = opts.text.trim().toLowerCase();
      if (lruGet(atlasCache, aKey) === undefined && !prefetchInflight.has(`a:${aKey}`)) {
        prefetchInflight.add(`a:${aKey}`);
        void sendBgMessage<WordAtlasData>({ type: "SIP_ATLAS_LOOKUP", word: opts.text })
          .then((atlas) => {
            if (atlas?.ok && atlas.found) lruSet(atlasCache, aKey, atlas, ATLAS_CACHE_MAX, ATLAS_CACHE_TTL_MS);
            else if (atlas?.ok) lruSet(atlasCache, aKey, null, ATLAS_CACHE_MAX, ATLAS_MISS_TTL_MS);
          })
          .catch(() => {})
          .finally(() => prefetchInflight.delete(`a:${aKey}`));
      }
    }
    const engines = this.engineChoice.activeEngines.length
      ? this.engineChoice.activeEngines
      : [this.engineChoice.current];
    for (const eng of engines) {
      const cKey = makeLookupCacheKey(opts, eng);
      if (lruGet(lookupCache, cKey) || prefetchInflight.has(`l:${cKey}`)) continue;
      prefetchInflight.add(`l:${cKey}`);
      const phraseCandidates = isTerm && opts.sentence ? extractPhraseCandidates(opts.sentence, opts.text) : [];
      void sendBgMessage<LookupResponse>({
        ...selectionLookup(opts, eng),
        ...(phraseCandidates.length ? { phraseCandidates } : {}),
      })
        .then((res) => {
          if (res?.ok) lruSet(lookupCache, cKey, res, LOOKUP_CACHE_MAX, LOOKUP_CACHE_TTL_MS);
        })
        .catch(() => {})
        .finally(() => prefetchInflight.delete(`l:${cKey}`));
    }
  }

  hide(): void {
    const restore = Boolean(this.shadow?.activeElement);
    this.cleanupDrag?.();
    this.cleanupDrag = null;
    this.pinned = false;
    this.customPos = null;
    this.requestSeq += 1;
    this.engineSeqs.clear();
    clearTimeout(this.copiedTimer);
    clearTimeout(this.pillDismissTimer);
    this.pillDismissTimer = undefined;
    this.stopAudio();
    this.currentOpts = null;
    this.currentData = null;
    this.cardEl = null;
    if (this.host) {
      this.host.remove();
      this.host = null;
      this.shadow = null;
    }
    if (restore && this.previousFocus?.isConnected) this.previousFocus.focus({ preventScroll: true });
    this.previousFocus = null;
  }

  private reposition(card: HTMLElement, rect: DOMRect): void {
    const fallbackW = card.classList.contains("card-term") ? 432 : 380;
    const measuredW = card.offsetWidth || Math.min(fallbackW, window.innerWidth - 20);
    const measuredH = card.offsetHeight || 220;
    if (this.customPos) {
      const maxLeft = Math.max(10, window.innerWidth - measuredW - 10);
      const maxTop = Math.max(10, window.innerHeight - measuredH - 10);
      const left = Math.min(maxLeft, Math.max(10, this.customPos.left));
      const top = Math.min(maxTop, Math.max(10, this.customPos.top));
      this.customPos = { left, top };
      card.style.left = `${left}px`;
      card.style.top = `${top}px`;
    } else {
      const pos = computePopoverPosition(
        rect,
        { width: measuredW, height: measuredH },
        { width: window.innerWidth, height: window.innerHeight },
        10,
        10,
      );
      card.style.left = `${pos.left}px`;
      card.style.top = `${pos.top}px`;
      card.dataset.placement = pos.placement;
    }
    const body = card.querySelector<HTMLElement>(".body");
    if (body) {
      body.tabIndex = body.scrollHeight > body.clientHeight + 1 ? 0 : -1;
    }
  }

  private async fetchSingleEngine(
    card: HTMLElement,
    opts: PopoverOpenOptions,
    engine: TranslateEngine,
    isPrimary: boolean,
    parentSeq: number,
    force = false,
  ): Promise<void> {
    const cacheKey = makeLookupCacheKey(opts, engine);
    if (!force) {
      const cached = lruGet(lookupCache, cacheKey);
      if (cached) {
        const nextResults = { ...(this.cardState.engineResults ?? {}) };
        nextResults[engine] = { engine, loading: false, data: cached };
        const preferred = this.cardState.preferredEngine ?? this.engineChoice.current;
        if (isPrimary || preferred === engine || !this.currentData) this.currentData = cached;
        this.cardState = {
          ...this.cardState,
          engineResults: nextResults,
          ...(isPrimary ? { loading: false } : {}),
        };
        this.renderCard(card);
        return;
      }
    }

    const engSeq = (this.engineSeqs.get(engine) ?? 0) + 1;
    this.engineSeqs.set(engine, engSeq);
    const startedUrl = this.openedUrl;
    const isTerm = isShortEnglishTerm(opts.text);
    const phraseCandidates =
      isPrimary && isTerm && opts.sentence ? extractPhraseCandidates(opts.sentence, opts.text) : [];

    const currentResults = { ...(this.cardState.engineResults ?? {}) };
    currentResults[engine] = { engine, loading: true, data: null };
    this.cardState = {
      ...this.cardState,
      engineResults: currentResults,
      ...(isPrimary ? { loading: true } : {}),
    };
    this.renderCard(card);

    let res: LookupResponse;
    try {
      res = await sendBgMessage<LookupResponse>({
        ...selectionLookup(opts, engine, force),
        ...(phraseCandidates.length ? { phraseCandidates } : {}),
      });
      if (
        parentSeq !== this.requestSeq ||
        engSeq !== this.engineSeqs.get(engine) ||
        location.href !== startedUrl ||
        !this.engineChoice.activeEngines.includes(engine)
      ) {
        return;
      }
      if (isPrimary && isTerm && res && !res.ok && !res.offline && res.errorCode !== "dictionary_miss") {
        const local = await sendBgMessage<LookupResponse>({
          type: "SIP_LOOKUP",
          text: opts.text,
          offlineOnly: true,
        }).catch(() => null);
        if (
          parentSeq !== this.requestSeq ||
          engSeq !== this.engineSeqs.get(engine) ||
          location.href !== startedUrl
        ) {
          return;
        }
        if (local?.engine === "offline" || local?.errorCode === "dictionary_miss") res = local;
      }
      if (res?.ok) {
        lruSet(lookupCache, cacheKey, res, LOOKUP_CACHE_MAX, LOOKUP_CACHE_TTL_MS);
      }
    } catch (e) {
      if (
        parentSeq !== this.requestSeq ||
        engSeq !== this.engineSeqs.get(engine) ||
        location.href !== startedUrl ||
        !this.engineChoice.activeEngines.includes(engine)
      ) {
        return;
      }
      res = {
        ok: false,
        error: e instanceof Error ? e.message : "查询失败，请确认 Sip 客户端已运行",
      };
    }

    const nextResults = { ...(this.cardState.engineResults ?? {}) };
    nextResults[engine] = { engine, loading: false, data: res };
    const preferred = this.cardState.preferredEngine ?? this.engineChoice.current;
    if (isPrimary || preferred === engine || !this.currentData) {
      this.currentData = res;
    }
    this.cardState = {
      ...this.cardState,
      engineResults: nextResults,
      ...(isPrimary ? { loading: false } : {}),
    };
    this.renderCard(card);
  }

  private async fetchLookup(card: HTMLElement, opts: PopoverOpenOptions, force = false): Promise<void> {
    const seq = ++this.requestSeq;
    const startedUrl = this.openedUrl;
    const isTerm = isShortEnglishTerm(opts.text);

    if (isTerm) {
      const aKey = opts.text.trim().toLowerCase();
      const cachedAtlas = !force ? lruGet(atlasCache, aKey) : undefined;
      if (cachedAtlas !== undefined) {
        this.cardState = { ...this.cardState, atlas: cachedAtlas, atlasLoading: false };
      } else {
        this.cardState = { ...this.cardState, atlasLoading: true };
        void sendBgMessage<WordAtlasData>({ type: "SIP_ATLAS_LOOKUP", word: opts.text })
          .then((atlas) => {
            if (atlas?.ok && atlas.found) lruSet(atlasCache, aKey, atlas, ATLAS_CACHE_MAX, ATLAS_CACHE_TTL_MS);
            else if (atlas?.ok) lruSet(atlasCache, aKey, null, ATLAS_CACHE_MAX, ATLAS_MISS_TTL_MS);
            if (seq !== this.requestSeq || location.href !== startedUrl) return;
            this.cardState = {
              ...this.cardState,
              atlas: atlas?.ok && atlas.found ? atlas : null,
              atlasLoading: false,
            };
            this.renderCard(card);
          })
          .catch(() => {
            if (seq !== this.requestSeq || location.href !== startedUrl) return;
            this.cardState = { ...this.cardState, atlasLoading: false };
            this.renderCard(card);
          });
      }
    }

    const engines = this.engineChoice.activeEngines.length
      ? [...this.engineChoice.activeEngines]
      : [this.engineChoice.current];
    await Promise.all(
      engines.map((eng, idx) => this.fetchSingleEngine(card, opts, eng, idx === 0, seq, force)),
    );
  }

  private async retryLookup(card: HTMLElement, opts: PopoverOpenOptions): Promise<void> {
    const engines = this.engineChoice.activeEngines.length
      ? [...this.engineChoice.activeEngines]
      : [this.engineChoice.current];
    const engineResults: Partial<Record<TranslateEngine, EngineLookupSlot>> = {};
    for (const eng of engines) {
      lookupCache.delete(makeLookupCacheKey(opts, eng));
      engineResults[eng] = { engine: eng, loading: true, data: null };
    }
    this.cardState = {
      ...this.cardState,
      loading: true,
      engineResults,
      statusText: undefined,
      statusTone: undefined,
      compareOpen: false,
      compareResult: null,
      compareEngine: undefined,
      compareLoading: false,
      translationMessage: undefined,
    };
    this.renderCard(card);
    await this.fetchLookup(card, opts, true);
  }

  private async saveHighlightAction(card: HTMLElement): Promise<void> {
    const opts = this.currentOpts;
    if (!opts || this.cardState.savingHighlight || this.cardState.saved) return;
    const paragraph = opts.translatedSelection;
    if (paragraph?.kind === "unavailable" || location.href !== this.openedUrl) return;
    if (!paragraph && (!this.currentData || this.currentData.offline || this.cardState.loading)) return;
    if (paragraph && !paragraph.isCurrent()) {
      this.cardState = { ...this.cardState, statusText: "原文或译文已更新，请重新选择。", statusTone: "err" };
      this.renderCard(card);
      return;
    }
    const color = this.cardState.hlColor ?? "amber";
    const note = this.cardState.hlNote?.trim() ?? "";
    const original = paragraph?.original ?? opts.text;
    const mainTranslation = paragraph?.translation
      ?? currentTranslation(this.currentData, this.cardState);
    const prefix = paragraph?.prefix ?? opts.prefix ?? "";
    const suffix = paragraph?.suffix ?? opts.suffix ?? "";
    const sourceUrl = opts.sourceUrl || location.href;
    const openedUrl = this.openedUrl;
    const anchorJson = JSON.stringify({
      quote: { exact: original, prefix, suffix },
      ...(paragraph
        ? { excerptScope: "paragraph", sourceLanguage: paragraph.sourceLanguage, translationLanguage: opts.targetLang }
        : { sentence: opts.sentence ?? "" }),
    });
    const externalId = makeHighlightExternalId(
      sourceUrl, original, prefix, suffix, opts.timestampSec, paragraph?.translation,
    );

    this.cardState = { ...this.cardState, savingHighlight: true };
    this.renderCard(card);

    try {
      const res = await sendBgMessage<{ ok?: boolean; highlight?: WebHighlightItem }>({
        type: "SIP_HIGHLIGHT_ADD",
        quoteOrig: original,
        quoteZh: mainTranslation,
        note,
        sourceKind: !paragraph && ["youtube", "bilibili", "netflix"].includes(opts.sourceKind ?? "")
          ? "media"
          : "article",
        sourceTitle: opts.sourceTitle || document.title,
        sourceAuthor: location.hostname,
        sourceUrl,
        timestampSec: opts.timestampSec,
        color,
        tags: [mainTranslation ? "双语摘录" : "原文摘录"],
        externalId,
        anchorJson,
      });
      if (this.currentOpts !== opts || location.href !== openedUrl) return;
      if (res?.ok && paragraph && !res.highlight?.id) {
        this.cardState = {
          ...this.cardState,
          savingHighlight: false,
          saved: true,
          statusText: "双语摘录已存，请在 Sip 中添加批注。",
          statusTone: "ok",
        };
      } else if (res?.ok) {
        const savedItem: WebHighlightItem = res.highlight ?? {
          id: externalId,
          externalId,
          quoteOrig: original,
          quoteZh: mainTranslation,
          note,
          color,
          sourceUrl,
          sourceTitle: opts.sourceTitle || document.title,
          anchorJson,
        };
        opts.onHighlightAdded?.(savedItem);
        this.cardState = {
          ...this.cardState,
          savingHighlight: false,
          saved: true,
          savedHighlight: savedItem,
          hlNote: savedItem.note ?? note,
          persistedHlNote: (savedItem.note ?? note).trim(),
          statusText: undefined,
          statusTone: undefined,
        };
      } else {
        this.cardState = {
          ...this.cardState,
          savingHighlight: false,
          statusText: "保存失败，请确认 Sip 已启动",
          statusTone: "err",
        };
      }
    } catch {
      if (this.currentOpts !== opts || location.href !== openedUrl) return;
      this.cardState = {
        ...this.cardState,
        savingHighlight: false,
        statusText: "保存失败，请确认 Sip 已启动",
        statusTone: "err",
      };
    }
    const focusNote = this.cardState.savedHighlight && this.shadow?.activeElement === card;
    this.renderCard(card);
    if (focusNote) card.querySelector<HTMLInputElement>("[data-role='quick-note']")?.focus();
  }

  private async playWordAudio(card: HTMLElement, kind: "uk" | "us"): Promise<void> {
    if (this.cardState.audioPlaying === kind || this.cardState.audioLoading === kind) {
      this.stopAudio();
      this.cardState = { ...this.cardState, audioPlaying: null, audioLoading: null };
      this.renderCard(card);
      return;
    }
    this.stopAudio();
    const opts = this.currentOpts;
    if (!opts) return;
    const atlas = this.cardState.atlas;
    const useAtlas = Boolean(atlas?.id && (kind === "uk" ? atlas.hasUk : atlas.hasUs));
    const cacheKey = useAtlas
      ? `atlas:${atlas!.id}:${kind}`
      : `speak:${opts.text.trim().toLowerCase()}:${kind}`;
    const playDataUrl = async (dataUrl: string) => {
      const audio = new Audio(dataUrl);
      this.activeAudio = audio;
      this.cardState = { ...this.cardState, audioLoading: null, audioPlaying: kind };
      this.renderCard(card);
      audio.onended = () => {
        if (this.activeAudio !== audio) return;
        this.activeAudio = null;
        this.cardState = { ...this.cardState, audioPlaying: null, audioLoading: null };
        if (this.cardEl === card && this.currentOpts === opts) this.renderCard(card);
      };
      audio.onerror = () => {
        if (this.activeAudio !== audio) return;
        this.activeAudio = null;
        this.cardState = { ...this.cardState, audioLoading: null, audioPlaying: kind };
        if (this.cardEl === card && this.currentOpts === opts) this.renderCard(card);
        speakEnglishWithBestVoice(opts.text, kind, () => {
          if (this.cardEl === card && this.currentOpts === opts) {
            this.cardState = { ...this.cardState, audioPlaying: null, audioLoading: null };
            this.renderCard(card);
          }
        });
      };
      await audio.play();
    };

    const cachedUrl = audioLruGet(cacheKey);
    if (cachedUrl) {
      try {
        await playDataUrl(cachedUrl);
        return;
      } catch {
        audioUrlCache.delete(cacheKey);
      }
    }

    this.cardState = { ...this.cardState, audioLoading: kind, audioPlaying: null };
    this.renderCard(card);
    try {
      const res = useAtlas
        ? await sendBgMessage<{ ok?: boolean; dataUrl?: string }>({
            type: "SIP_ATLAS_AUDIO",
            id: atlas!.id,
            kind,
          })
        : await sendBgMessage<{ ok?: boolean; dataUrl?: string }>({
            type: "SIP_VOCAB_SPEAK",
            word: opts.text.trim(),
            accent: kind,
          });
      if (this.currentOpts !== opts || this.cardState.audioLoading !== kind) return;
      if (res?.ok && res.dataUrl) {
        audioLruSet(cacheKey, res.dataUrl);
        await playDataUrl(res.dataUrl);
        return;
      }
    } catch {
      // Fallback to SpeechSynthesis
    }
    if (this.currentOpts !== opts || this.cardState.audioLoading !== kind) return;
    this.cardState = { ...this.cardState, audioLoading: null, audioPlaying: kind };
    this.renderCard(card);
    speakEnglishWithBestVoice(opts.text, kind, () => {
      if (this.cardEl === card && this.currentOpts === opts) {
        this.cardState = { ...this.cardState, audioPlaying: null, audioLoading: null };
        this.renderCard(card);
      }
    });
  }

  private bindSavedActions(card: HTMLElement, opts: PopoverOpenOptions): void {
    card.querySelector("[data-act='continue']")?.addEventListener("click", () => this.hide());
    card.querySelector("[data-act='jump-saved']")?.addEventListener("click", () => {
      const id = this.cardState.savedHighlight?.id;
      if (!id || !opts.onJumpToHighlight) return;
      if (opts.translatedSelection?.kind === "paragraph") opts.translatedSelection.revealOriginal();
      this.hide();
      opts.onJumpToHighlight(id);
    });

    bindSavedEdits(card, opts, currentTranslation(this.currentData, this.cardState), () =>
      this.currentOpts === opts && location.href === this.openedUrl ? this.cardState : null,
      () => this.renderCard(card),
    );
  }

  private renderTranslatedCard(card: HTMLElement, opts: PopoverOpenOptions, selection: TranslatedSelection): void {
    card.classList.remove("card-term");
    card.style.setProperty("--pop-fs", String(POPOVER_FONT_SCALES[this.fontSize].scale));
    replacePopoverCardHtml(card, translatedCardHtml(this.cardState, selection));
    this.reposition(card, opts.rect);
    this.bindSavedActions(card, opts);
    card.querySelector("[data-act='close']")?.addEventListener("click", () => this.hide());
    card.querySelector("[data-act='save-quote']")?.addEventListener("click", () => void this.saveHighlightAction(card));
    card.querySelector("[data-act='copy']")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(selection.selected);
        if (this.currentOpts === opts) this.cardState.statusText = "已复制所选文字";
      } catch {
        if (this.currentOpts === opts) this.cardState.statusText = "复制失败，可使用浏览器的复制快捷键";
      }
      if (this.currentOpts === opts) this.renderCard(card);
    });
  }

  private renderCard(card: HTMLElement): void {
    const opts = this.currentOpts;
    if (!opts) return;
    if (opts.translatedSelection) {
      this.renderTranslatedCard(card, opts, opts.translatedSelection);
      return;
    }
    const data = this.currentData;
    const { html, atlas, isTerm, title, mainTranslation, vocab } =
      lookupCardView(opts, data, { ...this.cardState, fontSize: this.fontSize }, this.engineChoice);
    card.classList.toggle("card-term", isTerm);
    card.style.setProperty("--pop-fs", String(POPOVER_FONT_SCALES[this.fontSize].scale));
    replacePopoverCardHtml(card, html);

    // Reposition immediately after render so edges never clip
    this.reposition(card, opts.rect);
    card.querySelector<HTMLImageElement>("img.atlas-img")?.addEventListener("load", () => {
      this.reposition(card, opts.rect);
    });

    card.querySelector("[data-act='cycle-font']")?.addEventListener("click", () => {
      this.fontSize = POPOVER_FONT_SCALES[this.fontSize].next;
      this.cardState = { ...this.cardState, fontSize: this.fontSize };
      this.renderCard(card);
      void saveSettings({ popoverFontSize: this.fontSize }).catch(() => {});
    });
    card.querySelector("[data-act='toggle-pin']")?.addEventListener("click", () => {
      this.pinned = !this.pinned;
      if (this.pinned && !this.customPos) {
        this.customPos = { left: card.offsetLeft, top: card.offsetTop };
      }
      this.cardState = { ...this.cardState, pinned: this.pinned };
      this.renderCard(card);
    });
    card.querySelector("[data-act='toggle-orig']")?.addEventListener("click", () => {
      this.cardState = { ...this.cardState, origExpanded: !this.cardState.origExpanded };
      this.renderCard(card);
    });
    card.querySelector("[data-act='toggle-engine-menu']")?.addEventListener("click", () => {
      this.cardState = { ...this.cardState, engineMenuOpen: !this.cardState.engineMenuOpen };
      this.renderCard(card);
    });
    const removeEngine = (engine: TranslateEngine) => {
      const res = this.engineChoice.toggleEngine(engine);
      if (!res.changed) return;
      const nextResults = { ...(this.cardState.engineResults ?? {}) };
      delete nextResults[engine];
      const nextPrimary = this.engineChoice.current;
      const nextPreferred =
        this.cardState.preferredEngine === engine ? nextPrimary : this.cardState.preferredEngine ?? nextPrimary;
      const nextData = nextResults[nextPreferred]?.data ?? nextResults[nextPrimary]?.data ?? this.currentData;
      this.currentData = nextData;
      this.cardState = {
        ...this.cardState,
        engineResults: nextResults,
        preferredEngine: nextPreferred,
        loading: nextResults[nextPrimary]?.loading ?? false,
        translationMessage: undefined,
      };
      this.renderCard(card);
    };
    card.querySelectorAll<HTMLButtonElement>("[data-engine]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const engine = normalizeSelectionTranslateEngine(btn.dataset.engine);
        if (!engine) return;
        const already = this.engineChoice.activeEngines.includes(engine);
        if (already) {
          removeEngine(engine);
          return;
        }
        const toggled = this.engineChoice.toggleEngine(engine);
        if (!toggled.changed) return;
        const nextResults = { ...(this.cardState.engineResults ?? {}) };
        nextResults[engine] = { engine, loading: true, data: null };
        this.cardState = { ...this.cardState, engineResults: nextResults };
        this.renderCard(card);
        void this.fetchSingleEngine(card, opts, engine, false, this.requestSeq);
      });
    });
    card.querySelectorAll<HTMLButtonElement>("[data-remove-engine]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const engine = normalizeSelectionTranslateEngine(btn.dataset.removeEngine);
        if (engine) removeEngine(engine);
      });
    });
    card.querySelectorAll<HTMLButtonElement>("[data-adopt-engine]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const engine = normalizeSelectionTranslateEngine(btn.dataset.adoptEngine);
        if (!engine) return;
        const slot = this.cardState.engineResults?.[engine];
        if (!slot?.data || !lookupTextResult(slot.data)) return;
        this.engineChoice.setPrimary(engine);
        this.currentData = slot.data;
        this.cardState = {
          ...this.cardState,
          preferredEngine: engine,
          statusText: undefined,
          translationMessage: undefined,
        };
        this.renderCard(card);
      });
    });
    card.querySelectorAll<HTMLButtonElement>("[data-retry-engine]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const engine = normalizeSelectionTranslateEngine(btn.dataset.retryEngine);
        if (!engine) return;
        const isPrimary = this.engineChoice.activeEngines[0] === engine;
        void this.fetchSingleEngine(card, opts, engine, isPrimary, this.requestSeq, true);
      });
    });
    card.querySelectorAll<HTMLButtonElement>("[data-copy-engine]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const engine = normalizeSelectionTranslateEngine(btn.dataset.copyEngine);
        if (!engine) return;
        const txt = lookupTextResult(this.cardState.engineResults?.[engine]?.data);
        if (!txt) return;
        const copied = await navigator.clipboard?.writeText(txt).then(() => true, () => false);
        if (this.currentOpts !== opts || location.href !== this.openedUrl) return;
        if (copied) {
          clearTimeout(this.copiedTimer);
          this.cardState = { ...this.cardState, copiedEngine: engine };
          this.renderCard(card);
          this.copiedTimer = window.setTimeout(() => {
            if (this.cardState.copiedEngine === engine) {
              this.cardState = { ...this.cardState, copiedEngine: null };
              if (this.cardEl && this.currentOpts === opts) this.renderCard(this.cardEl);
            }
          }, 1400);
        } else {
          this.cardState = { ...this.cardState, statusText: "未能复制，请选中文字复制", statusTone: "err" };
          this.renderCard(card);
        }
      });
    });
    const followupInput = card.querySelector<HTMLInputElement>("[data-role='quick-followup']");
    if (followupInput) {
      let warmedOnType = false;
      followupInput.addEventListener("input", () => {
        this.cardState.followupDraft = followupInput.value;
        card.querySelector<HTMLButtonElement>("[data-act='followup-send']")?.classList.toggle(
          "has-text",
          Boolean(followupInput.value.trim()),
        );
        if (!warmedOnType && followupInput.value.trim()) {
          warmedOnType = true;
          void sendBgMessage({ type: "SIP_AI_WARM" }).catch(() => {});
        }
      });
    }
    card.querySelector("[data-act='followup-send']")?.addEventListener("click", () => {
      const preferredEng = this.cardState.preferredEngine ?? this.engineChoice.current;
      const preferredData = this.cardState.engineResults?.[preferredEng]?.data ?? this.currentData;
      const translation = (currentTranslation(this.currentData, this.cardState) || preferredData?.dict?.meaning || "").trim() || undefined;
      const engineLabel = translation
        ? (preferredData?.engineLabel || preferredData?.engine || SELECTION_ENGINE_LABELS[preferredEng])
        : undefined;
      const question = (this.cardState.followupDraft ?? "").trim() || undefined;
      const payload: SelectionAskPayload = {
        text: opts.text,
        url: opts.sourceUrl || location.href,
        ...(translation ? { translation } : {}),
        ...(engineLabel ? { engineLabel } : {}),
        ...(question ? { question } : {}),
      };
      const ask = opts.onAskSelection;
      this.hide();
      ask?.(payload);
    });
    card.querySelector("[data-act='retry-lookup']")?.addEventListener("click", () => {
      void this.retryLookup(card, opts);
    });
    card.querySelector("[data-act='consent-translate']")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget as HTMLButtonElement | null;
      if (btn) {
        btn.disabled = true;
        btn.textContent = "启用中…";
      }
      await sendBgMessage({
        type: "SIP_SAVE_SETTINGS",
        patch: { standaloneOnlineTranslateConsent: true },
      }).catch(() => {});
      void this.retryLookup(card, opts);
    });

    card.querySelectorAll<HTMLButtonElement>("[data-word-audio]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const kind = btn.dataset.wordAudio === "uk" ? "uk" : "us";
        void this.playWordAudio(card, kind);
      });
    });
    card.querySelector("[data-act='toggle-review']")?.addEventListener("click", () => {
      this.cardState = { ...this.cardState, reviewOpen: !Boolean(this.cardState.reviewOpen) };
      this.renderCard(card);
    });
    card.querySelectorAll<HTMLButtonElement>("[data-rate]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!vocab || this.cardState.ratingBusy != null) return;
        const grade = Number(btn.dataset.rate);
        const labels = ["", "重来", "困难", "良好", "简单"];
        this.cardState = { ...this.cardState, ratingBusy: grade, statusText: undefined };
        this.renderCard(card);
        try {
          const res = await sendBgMessage<{
            ok?: boolean;
            error?: string;
            updated?: { card?: { scheduled_days?: number } };
          }>({ type: "SIP_VOCAB_RATE", id: vocab.id, grade });
          if (res?.ok) {
            const days = res.updated?.card?.scheduled_days ?? 0;
            vocab.due = false;
            invalidateWordLookupCache(opts.text);
            opts.onVocabChanged?.();
            this.cardState = {
              ...this.cardState,
              ratingBusy: null,
              reviewOpen: false,
              fsrsLabel: `已评「${labels[grade]}」${days > 0 ? ` · ${days} 天后复习` : " · 稍后巩固"}`,
            };
          } else {
            this.cardState = { ...this.cardState, ratingBusy: null, statusText: res?.error || "评分失败", statusTone: "err" };
          }
          this.renderCard(card);
        } catch {
          this.cardState = { ...this.cardState, ratingBusy: null, statusText: "评分失败", statusTone: "err" };
          this.renderCard(card);
        }
      });
    });

    card.querySelector("[data-act='save-phrase']")?.addEventListener("click", async () => {
      if (!data?.phrase) return;
      const res = await sendBgMessage<{ ok?: boolean }>({
        type: "SIP_VOCAB_ADD",
        word: data.phrase.text,
        surface: data.phrase.text,
        ipa: data.phrase.ipa || "",
        meaning: data.phrase.meaning,
        tag: data.phrase.tagLabel || "短语",
        sentence: opts.sentence || data.phrase.text,
        sourceKind: opts.sourceKind || "web",
        episodeTitle: opts.sourceTitle || document.title,
        showTitle: location.hostname,
        sourceUrl: opts.sourceUrl || location.href,
      }).catch(() => ({ ok: false }));
      if (res?.ok) {
        invalidateWordLookupCache(data.phrase.text);
        opts.onVocabChanged?.();
        this.cardState = { ...this.cardState, phraseSaved: true, statusText: "已收藏短语", statusTone: "ok" };
        this.renderCard(card);
      }
    });

    card.querySelectorAll<HTMLButtonElement>("[data-hl-color]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.cardState = {
          ...this.cardState,
          hlColor: btn.dataset.hlColor as "amber" | "green" | "blue" | "pink",
        };
        this.renderCard(card);
      });
    });

    this.bindSavedActions(card, opts);

    card.querySelector("[data-act='close']")?.addEventListener("click", () => this.hide());
    card.querySelector("[data-act='speak']")?.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      this.ttsPlayer.toggle(opts.text, isShortEnglishTerm(opts.text));
    });
    card.querySelector("[data-act='tts-toggle-pause']")?.addEventListener("click", () => {
      this.ttsPlayer.pauseOrResume();
    });
    card.querySelector("[data-act='tts-stop']")?.addEventListener("click", () => {
      this.ttsPlayer.stop();
    });
    card.querySelector("[data-act='toggle-contexts']")?.addEventListener("click", () => {
      this.cardState = { ...this.cardState, contextsOpen: !this.cardState.contextsOpen };
      this.renderCard(card);
    });
    card.querySelector("[data-act='reconnect']")?.addEventListener("click", async () => {
      this.cardState = { ...this.cardState, reconnecting: true };
      this.renderCard(card);
      const st = await sendBgMessage<BridgeStatus>({ type: "SIP_AUTO_PAIR" }).catch(() => ({
        connected: false,
      }));
      if (this.currentOpts !== opts || location.href !== this.openedUrl) return;
      this.cardState = { ...this.cardState, reconnecting: false };
      if (st.connected) {
        await this.retryLookup(card, opts);
      } else {
        this.cardState = { ...this.cardState, statusText: "Sip 尚未启动", statusTone: "err" };
        this.renderCard(card);
      }
    });
    card.querySelector("[data-act='copy']")?.addEventListener("click", async () => {
      const txt = currentTranslation(this.currentData, this.cardState) || data?.dict?.meaning || opts.text;
      const copied = await navigator.clipboard?.writeText(txt).then(() => true, () => false);
      if (this.currentOpts !== opts || this.currentData !== data || location.href !== this.openedUrl) return;
      this.cardState = {
        ...this.cardState, statusText: copied ? "已复制" : "未能复制，请选中文字复制",
        statusTone: copied ? "ok" : "err",
      };
      this.renderCard(card);
    });
    card.querySelector("[data-act='word-tips']")?.addEventListener("click", async () => {
      this.cardState = { ...this.cardState, tipsLoading: true, tipsError: undefined };
      this.renderCard(card);
      const res = await sendBgMessage<WordMemoryTipsResponse>({
        type: "SIP_WORD_TIPS",
        word: title,
        sentence: opts.sentence ?? "",
      }).catch((e) => ({ ok: false, error: e instanceof Error ? e.message : "生成失败" }));
      if (res?.ok) {
        this.cardState = { ...this.cardState, tipsLoading: false, tips: res };
      } else {
        this.cardState = {
          ...this.cardState,
          tipsLoading: false,
          tipsError: res?.error || "生成失败，请检查 Sip 模型配置",
        };
      }
      this.renderCard(card);
    });
    card.querySelector("[data-act='known']")?.addEventListener("click", async () => {
      invalidateWordLookupCache(title);
      invalidateWordLookupCache(opts.text);
      await sendBgMessage({ type: "SIP_VOCAB_KNOWN", word: title }).catch(() => {});
      opts.onVocabChanged?.();
      this.hide();
    });
    card.querySelector("[data-act='analyze']")?.addEventListener("click", async () => {
      this.cardState = { ...this.cardState, analyzing: true, analysisError: undefined };
      this.renderCard(card);
      const res: SentenceAnalysisResponse = await sendBgMessage<SentenceAnalysisResponse>({
        type: "SIP_ANALYZE",
        sentence: opts.text,
        context: opts.sentence ?? "",
        title: opts.sourceTitle ?? document.title,
      }).catch((e) => ({ ok: false, error: e instanceof Error ? e.message : "析句失败" }));
      if (this.currentOpts !== opts) return;
      if (res.ok && res.analysis) {
        this.cardState = { ...this.cardState, analyzing: false, analysis: res.analysis };
      } else {
        this.cardState = {
          ...this.cardState,
          analyzing: false,
          analysisError: res.error || "析句失败",
        };
      }
      this.renderCard(card);
    });
    card.querySelector("[data-act='save-vocab']")?.addEventListener("click", async () => {
      if (this.cardState.savingVocab || this.cardState.saved) return;
      const meaning = (data?.dict?.meaning || data?.meaning || data?.translation || "").trim();
      this.cardState = { ...this.cardState, savingVocab: true, statusText: undefined };
      this.renderCard(card);
      const res = await sendBgMessage<{ ok?: boolean; error?: string }>({
        type: "SIP_VOCAB_ADD",
        word: data?.dict?.lemma || data?.lemma || opts.text,
        surface: opts.text,
        ipa: data?.dict?.ipa || data?.phonetic || atlas?.us || "",
        meaning,
        tag: data?.dict?.tagLabel || atlas?.cefr || "",
        sentence: opts.sentence || opts.text,
        sentenceZh: !isTerm ? mainTranslation : undefined,
        sourceKind: opts.sourceKind || "web",
        episodeTitle: opts.sourceTitle || document.title,
        showTitle: location.hostname,
        sourceUrl: opts.sourceUrl || location.href,
        start: opts.timestampSec ?? 0,
        end: opts.timestampSec ? opts.timestampSec + 4 : 0,
        thumbnail: opts.thumbnail,
      }).catch(() => ({ ok: false, error: undefined }));
      if (this.currentOpts !== opts) return;
      if (res?.ok) {
        invalidateWordLookupCache(opts.text);
        invalidateWordLookupCache(data?.dict?.lemma || data?.lemma || opts.text);
        if (vocab) vocab.contextsCount = (vocab.contextsCount || 1) + 1;
        opts.onVocabChanged?.();
        this.cardState = {
          ...this.cardState,
          savingVocab: false,
          saved: true,
          statusText: undefined,
          statusTone: undefined,
        };
      } else {
        this.cardState = {
          ...this.cardState,
          savingVocab: false,
          statusText: res?.error || "保存失败，请重试",
          statusTone: "err",
        };
      }
      this.renderCard(card);
    });
    card.querySelector("[data-act='save-quote']")?.addEventListener("click", () => {
      void this.saveHighlightAction(card);
    });
  }

  refreshEnginePreference(): void {
    if (this.cardEl) this.renderCard(this.cardEl);
  }
}
