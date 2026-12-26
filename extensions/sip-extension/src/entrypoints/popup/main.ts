/**
 * [INPUT]: 工具栏固定状态、扩展连接状态、当前标签、页面语言探测、本地偏好与多倍率图标。
 * [OUTPUT]: Safari 用方向键选择阅读动作，按系统符号显示快捷键。可选择独立伴读窗。连接动作在站点偏好下方。极简原生菜单风弹窗：域名主标题 + 图标角连接圆点 + 本机与云端正文朗读 + 场景自适应主动作 + 统一清单 + 人话站点开关。
 * [POS]: 工具栏弹窗入口。保留打开弹窗时的标签编号供伴读、剪藏与语音使用；低频设置统一去完整设置页。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { safariExtension } from "../../lib/companionWindow.ts";
import { showPinLink } from "../../lib/toolbarPin.ts";
import type { ClipResult } from "../../lib/clipReceipt";
import { matchesDomain, normalizeHost, toggleDomainInList } from "../../lib/domainRules";
import {
  ENGINE_LABELS,
  PERSONA_LABELS,
  STYLE_LABELS,
  resolvePopupScene,
  type PageLang,
} from "../../lib/popupModel";
import { detectPdfOrArxivUrl } from "../../lib/readability";
import { formatShortcut, parseCommandShortcut } from "../../lib/shortcuts";
import { getBrowserRuntime, sendBgMessage } from "../../lib/storage";
import {
  DEFAULT_EXT_SETTINGS,
  SELECTION_TOOLBAR_CATALOG,
  normalizeSelectionToolbarItems,
  normalizeVocabHighlightStyle,
  type BilingualDisplayMode,
  type BilingualStyle,
  type BridgeStatus,
  type ExtSettings,
  type PdfDetectResult,
  type SelectionActionMode,
  type SelectionToolbarAction,
  type ShortcutActionId,
  type TranslateEngine,
  type TranslatePersona,
  type VocabHighlightStyle,
} from "../../lib/types";
import type { TtsStatus } from "../../lib/voiceClient.ts";
import { filePage } from "../../lib/voicePanel";

interface TabState {
  host: string;
  url: string;
  title: string;
  bilingualActive: boolean;
  displayMode: BilingualDisplayMode;
  highlightCount: number;
  vocabHitCount: number;
  isYouTube: boolean;
  videoPlatform?: string | null;
  pdfInfo?: PdfDetectResult | null;
  isAutoDomain: boolean;
  isDisabledDomain: boolean;
  pageLang: PageLang;
  probedMedia?: {
    platform: string;
    title: string;
    author: string;
    description: string;
    mediaUrl?: string;
    protectedStream?: boolean;
  } | null;
}

const app = document.getElementById("app")!;

let status: BridgeStatus = { connected: false, bridgeUrl: "http://127.0.0.1:41937" };
let settings: ExtSettings = { ...DEFAULT_EXT_SETTINGS };
let tabState: TabState = {
  host: "",
  url: "",
  title: "",
  bilingualActive: false,
  displayMode: "bilingual",
  highlightCount: 0,
  vocabHitCount: 0,
  isYouTube: false,
  videoPlatform: null,
  pdfInfo: null,
  isAutoDomain: false,
  isDisabledDomain: false,
  pageLang: "non-zh",
};

let readerStatus: TtsStatus | null = null;
let pillSaveError = false;
let pairingOpen = false;
let quickOpen = false;
let selQuickOpen = false;
let selDemoVisible = false;
let morePrefsOpen = false;
let toolbarMinHint = false;
let feedbackMsg = "";
let feedbackErr = false;
let busyClip = false;
let clipFailed = false;
let busyPair = false;
let busyPdf = false;
let busyCloudAsr = false;
let sourceTabId: number | undefined;
let activeWindowId: number | undefined;
let commandsApiAvailable = false;
let liveShortcuts: Record<string, string> = {};

const FALLBACK_SHORTCUTS: Record<string, string> = {
  "toggle-bilingual": "⌥⇧T",
  "clip-page": "⌥⇧S",
  "open-companion": "⌥⇧B",
};

function shortcutBadge(cmd: string): string {
  const custom = settings.customShortcuts;
  if (custom && cmd in custom) {
    const val = custom[cmd as ShortcutActionId];
    return val ? formatShortcut(val) : "";
  }
  if (commandsApiAvailable && (liveShortcuts[cmd] || !safariExtension())) return liveShortcuts[cmd] || "";
  return FALLBACK_SHORTCUTS[cmd] || "";
}

function hasMissingCoreShortcut(): boolean {
  if (!commandsApiAvailable || safariExtension()) return false;
  return ["toggle-bilingual", "clip-page", "open-companion"].some((name) => !liveShortcuts[name]);
}

function openShortcutsPage(): void {
  if (safariExtension()) return openOptionsPage("#shortcuts");
  const tabs = getBrowserRuntime()?.tabs as
    | { create?: (opts: { url: string }) => Promise<unknown> | void }
    | undefined;
  void tabs?.create?.({ url: "chrome://extensions/shortcuts" });
  window.close();
}

const ICONS = {
  search: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7.5"/><path d="m20.5 20.5-4.2-4.2"/></svg>`,
  gear: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  bookmark: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>`,
  companion: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="3"/><path d="M15 3v18"/></svg>`,
  languages: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>`,
  captions: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2.5"/><path d="M7 15h4M15 15h2M7 11h2M13 11h4"/></svg>`,
  chevron: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`,
  arrowRight: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>`,
  heart: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>`,
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function queryActiveTab(msg: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const api = getBrowserRuntime();
  if (!api?.tabs?.query || !api?.tabs?.sendMessage) return null;
  const tabs = await api.tabs.query({ active: true, currentWindow: true });
  const id = sourceTabId ?? tabs[0]?.id;
  if (typeof id !== "number") return null;
  return (await api.tabs.sendMessage(id, msg).catch(() => null)) as Record<string, unknown> | null;
}

function openOptionsPage(hash = ""): void {
  const rt = getBrowserRuntime()?.runtime as
    | { openOptionsPage?: () => Promise<void> | void; getURL?: (p: string) => string }
    | undefined;
  const tabs = getBrowserRuntime()?.tabs as
    | { create?: (opts: { url: string }) => Promise<unknown> | void }
    | undefined;
  if (!hash && typeof rt?.openOptionsPage === "function") {
    void rt.openOptionsPage();
  } else if (typeof rt?.getURL === "function") {
    void tabs?.create?.({ url: rt.getURL(`options.html${hash}`) });
  }
  window.close();
}

function showMsg(msg: string, isErr = false): void {
  feedbackMsg = msg;
  feedbackErr = isErr;
  render();
}

function renderTranslateSummary(): string {
  const engineLabel = ENGINE_LABELS[settings.translateEngine] ?? "智能翻译";
  const styleLabel = STYLE_LABELS[settings.bilingualStyle] ?? "柔和";
  const showPersona = settings.translateEngine === "auto" || settings.translateEngine === "ai";
  const personaLabel = PERSONA_LABELS[settings.translatePersona] ?? "标准";
  return `${engineLabel} · ${styleLabel}${showPersona ? ` · ${personaLabel}` : ""}`;
}

function renderTranslateQuickPanel(): string {
  const engines: TranslateEngine[] = ["auto", "ai", "google", "microsoft", "bilibili"];
  const personas: TranslatePersona[] = ["standard", "tech", "academic", "qiaomu"];
  const styles: BilingualStyle[] = ["subtle", "tint", "underline", "blur"];
  const showPersona = settings.translateEngine === "auto" || settings.translateEngine === "ai";
  const engineShort: Record<TranslateEngine, string> = {
    auto: "智能",
    ai: "AI",
    google: "Google",
    microsoft: "微软",
    bilibili: "B站",
  };

  return `
    <div class="quick-panel" id="translate-quick-panel">
      <div class="qp-row">
        <span class="qp-label">引擎</span>
        <div class="seg">
          ${engines
            .map(
              (id) =>
                `<button type="button" data-engine="${id}" class="${settings.translateEngine === id ? "active" : ""}">${engineShort[id]}</button>`,
            )
            .join("")}
        </div>
      </div>
      <div class="qp-row" ${showPersona ? "" : "hidden"}>
        <span class="qp-label">口吻</span>
        <div class="seg">
          ${personas
            .map(
              (id) =>
                `<button type="button" data-persona="${id}" class="${settings.translatePersona === id ? "active" : ""}">${PERSONA_LABELS[id]}</button>`,
            )
            .join("")}
        </div>
      </div>
      <div class="qp-row">
        <span class="qp-label">样式</span>
        <div class="seg">
          ${styles
            .map(
              (id) =>
                `<button type="button" data-style="${id}" class="${settings.bilingualStyle === id ? "active" : ""}">${STYLE_LABELS[id]}</button>`,
            )
            .join("")}
        </div>
      </div>
      <button type="button" class="qp-more" id="btn-more-translation">
        <span>更多翻译与划词设置</span>
        ${ICONS.arrowRight}
      </button>
    </div>
  `;
}

function renderModeControl(): string {
  const mode = tabState.displayMode === "translation-only" ? "translation-only" : "bilingual";
  return `
    <div class="mode-seg" role="group" aria-label="阅读语言模式">
      <button type="button" data-mode="off">原文</button>
      <button type="button" data-mode="bilingual" class="${mode === "bilingual" ? "active" : ""}">双语</button>
      <button type="button" data-mode="translation-only" class="${mode === "translation-only" ? "active" : ""}">仅译</button>
    </div>
  `;
}

function renderTranslateTrigger(): string {
  return `
    <div class="hero-sub-wrap">
      <button type="button" class="hero-sub ${quickOpen ? "open" : ""}" id="btn-translate-quick" aria-expanded="${quickOpen}" aria-controls="translate-quick-panel">
        <span>${renderTranslateSummary()}</span>
        ${ICONS.chevron}
      </button>
      ${quickOpen ? renderTranslateQuickPanel() : ""}
    </div>
  `;
}

function renderClipRow(label: string): string {
  const text = busyClip ? "正在保存…" : clipFailed ? "重试保存" : label;
  const kbd = shortcutBadge("clip-page");
  return `
    <button type="button" id="btn-clip" class="menu-row" aria-label="${label}" ${busyClip || sourceTabId === undefined ? "disabled" : ""}>
      <span class="mr-icon">${ICONS.bookmark}</span>
      <span class="mr-label">${text}</span>
      ${busyClip ? `<span class="mr-meta">处理中</span>` : kbd ? `<span class="mr-kbd">${escapeHtml(kbd)}</span>` : ""}
    </button>
  `;
}

function renderCompanionRow(): string {
  const kbd = shortcutBadge("open-companion");
  const main = `
    <button type="button" id="btn-companion" class="menu-row" aria-label="打开 AI 伴读">
      <span class="mr-icon">${ICONS.companion}</span>
      <span class="mr-label">打开 AI 伴读</span>
      ${kbd ? `<span class="mr-kbd">${escapeHtml(kbd)}</span>` : ""}
    </button>
  `;
  if (!safariExtension() || sourceTabId === undefined || activeWindowId === undefined) return main;
  return `<div class="companion-actions">${main}
    <button type="button" id="btn-companion-window" aria-label="在独立窗口伴读，跟随当前窗口的标签页">
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
        <rect x="1.5" y="5.5" width="9" height="9" rx="2"/><path d="M5.5 3.5a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2"/>
      </svg>独立窗口
    </button>
  </div>`;
}

function renderSelectionDemo(mode: SelectionActionMode): string {
  const activeItems = normalizeSelectionToolbarItems(settings.selectionToolbarItems);
  const labelMap = new Map(SELECTION_TOOLBAR_CATALOG.map((it) => [it.id, it.label]));
  const labels = activeItems.map((id) => labelMap.get(id) ?? id);
  const shown = labels.length > 4 ? [...labels.slice(0, 3), `+${labels.length - 3}`] : labels;
  const kbd = shortcutBadge("toggle-bilingual") || "⌥⇧T";

  if (mode === "toolbar") {
    return `
      <div class="sel-demo" id="sel-mode-demo" data-mode="toolbar" aria-live="polite">
        <div class="demo-stage">
          <div class="demo-pill">${shown.map((l) => `<span>${escapeHtml(l)}</span>`).join(`<i aria-hidden="true"></i>`)}</div>
          <div class="demo-line">Good ideas <span class="demo-sel">spread slowly</span></div>
        </div>
        <div class="demo-caption">已切到操作条 · 选中文字后浮出所选按钮，点击再执行</div>
      </div>
    `;
  }
  if (mode === "instant") {
    return `
      <div class="sel-demo" id="sel-mode-demo" data-mode="instant" aria-live="polite">
        <div class="demo-stage">
          <div class="demo-line">Good ideas <span class="demo-sel">spread slowly</span></div>
          <div class="demo-card"><b>spread slowly</b><span>缓慢传播</span></div>
        </div>
        <div class="demo-caption">已切到即刻译 · 选中文字松手立刻出译文卡，无需再点</div>
      </div>
    `;
  }
  return `
    <div class="sel-demo" id="sel-mode-demo" data-mode="off" aria-live="polite">
      <div class="demo-stage demo-stage-off">
        <div class="demo-line">Good ideas <span class="demo-sel quiet">spread slowly</span></div>
        <span class="demo-kbd">${escapeHtml(kbd)}</span>
      </div>
      <div class="demo-caption">已关闭 · 划词不弹窗打扰，选中后按 ${escapeHtml(kbd)} 可随时翻译</div>
    </div>
  `;
}

function renderSelectionQuickPanel(): string {
  const curSelEngine = settings.selectionTranslateEngine ?? "";
  const activeItems = new Set(normalizeSelectionToolbarItems(settings.selectionToolbarItems));
  const selEngines: Array<[string, string]> = [
    ["", "跟随"],
    ["auto", "智能"],
    ["ai", "AI"],
    ["google", "Google"],
    ["microsoft", "微软"],
  ];
  return `
    <div class="quick-panel" id="sel-quick-panel">
      <div class="qp-col">
        <div class="qp-head-line">
          <span class="qp-label">操作条按钮</span>
          ${toolbarMinHint ? `<span class="qp-hint">至少保留一个按钮</span>` : ""}
        </div>
        <div class="chip-grid" role="group" aria-label="操作条显示按钮">
          ${SELECTION_TOOLBAR_CATALOG.map(
            (item) =>
              `<button type="button" class="item-chip ${activeItems.has(item.id) ? "active" : ""}" data-toolbar-item="${item.id}" aria-pressed="${activeItems.has(item.id)}">${escapeHtml(item.label)}</button>`,
          ).join("")}
        </div>
      </div>
      <div class="qp-row">
        <span class="qp-label">划词引擎</span>
        <div class="seg">
          ${selEngines
            .map(
              ([id, lbl]) =>
                `<button type="button" data-sel-engine="${id}" class="${curSelEngine === id ? "active" : ""}">${lbl}</button>`,
            )
            .join("")}
        </div>
      </div>
      <button type="button" class="qp-more" id="btn-more-selection">
        <span>更多划词与翻译设置</span>
        ${ICONS.arrowRight}
      </button>
    </div>
  `;
}

function renderSelectionToolbarRow(): string {
  const modes: Array<[SelectionActionMode, string]> = [
    ["off", "关闭"],
    ["toolbar", "操作条"],
    ["instant", "即刻译"],
  ];
  return `
    <div class="pref-row-sel">
      <button type="button" id="btn-sel-quick" class="pref-trigger ${selQuickOpen ? "open" : ""}" aria-expanded="${selQuickOpen}" aria-controls="sel-quick-panel">
        <span>划词操作条</span>
        ${ICONS.chevron}
      </button>
      <div class="seg" role="group" aria-label="划词操作条模式">
        ${modes
          .map(
            ([id, lbl]) =>
              `<button type="button" data-selmode="${id}" class="${settings.selectionActionMode === id ? "active" : ""}">${lbl}</button>`,
          )
          .join("")}
      </div>
    </div>
    ${selDemoVisible || selQuickOpen ? renderSelectionDemo(settings.selectionActionMode) : ""}
    ${selQuickOpen ? renderSelectionQuickPanel() : ""}
  `;
}

function renderMorePrefsRow(): string {
  const enabled = Boolean(settings.vocabHighlightEnabled);
  const style = normalizeVocabHighlightStyle(settings.vocabHighlightStyle);
  const curMode: "off" | VocabHighlightStyle = enabled ? style : "off";
  const statusMap: Record<"off" | VocabHighlightStyle, string> = {
    off: "已关",
    underline: "下划线",
    tint: "淡底",
    wavy: "强调",
  };
  return `
    <div class="more-prefs-wrap">
      <button type="button" id="btn-more-prefs" class="more-toggle ${morePrefsOpen ? "open" : ""}" aria-expanded="${morePrefsOpen}" aria-controls="more-prefs-panel">
        <span>生词样式与更多偏好</span>
        <span class="more-toggle-meta">${statusMap[curMode]}${ICONS.chevron}</span>
      </button>
      ${
        morePrefsOpen
          ? `<div class="quick-panel" id="more-prefs-panel">
              <div class="qp-row">
                <span class="qp-label">生词标注</span>
                <div class="seg" role="group" aria-label="生词高亮样式">
                  <button type="button" data-vocab-style="off" class="${curMode === "off" ? "active" : ""}">关闭</button>
                  <button type="button" data-vocab-style="underline" class="${curMode === "underline" ? "active" : ""}">下划线</button>
                  <button type="button" data-vocab-style="tint" class="${curMode === "tint" ? "active" : ""}">淡底</button>
                  <button type="button" data-vocab-style="wavy" class="${curMode === "wavy" ? "active" : ""}">强调</button>
                </div>
              </div>
              <div class="vocab-preview" aria-hidden="true">A Christmas <span class="vp-word vp-${curMode}">sermon</span>, accepting gifts</div>
              <label class="pref-row qp-toggle-row" for="tog-web-highlights">
                <span class="qp-label-ink">恢复网页划线</span>
                <input id="tog-web-highlights" type="checkbox" class="toggle" ${settings.webHighlightsEnabled ? "checked" : ""} />
              </label>
              <label class="pref-row qp-toggle-row" for="tog-show-pill">
                <span class="qp-label-ink">显示网页悬浮球</span>
                <input id="tog-show-pill" type="checkbox" class="toggle" ${settings.showFloatingPill ? "checked" : ""} />
              </label>
              <button type="button" class="qp-more" id="btn-more-all">
                <span>打开完整设置（快捷键 · 模型 · 词库 · 字幕）</span>
                ${ICONS.arrowRight}
              </button>
            </div>`
          : ""
      }
    </div>
  `;
}

function renderSafariConnection(): string {
  return `<div class="safari-connection">
    <div class="safari-account">
      <button type="button" id="btn-autopair" ${busyPair ? "disabled" : ""}>
        <svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
          <rect x="1.5" y="2.5" width="15" height="10.5" rx="2"/><path d="M9 13v3M6 16h6"/>
        </svg>${busyPair ? "连接中…" : "连接本机 Sip"}
      </button>
      <button type="button" id="btn-open-standalone">账号与模型</button>
      <button type="button" id="btn-toggle-pair" aria-expanded="${pairingOpen}">连接码</button>
    </div>
    ${pairingOpen ? `<div class="pair-row">
      <input id="pair-code" class="pair-input" aria-label="Sip 连接码" placeholder="粘贴 Sip 桌面端生成的连接码" />
      <button type="button" id="btn-apply-pair" class="btn-sec btn-sm">绑定</button>
    </div>` : ""}
  </div>`;
}

function render(): void {
  const safari = safariExtension();
  document.documentElement.classList.toggle("sip-safari", safari);
  const isAuto = matchesDomain(tabState.host, settings.autoBilingualDomains);
  const isDisabled = matchesDomain(tabState.host, settings.disabledDomains);
  const hiddenRules = settings.hiddenPillDomains.filter((rule) => matchesDomain(tabState.host, [rule]));
  const canRestore = settings.showFloatingPill && hiddenRules.length > 0 && !isDisabled && !tabState.videoPlatform;
  const inherited = hiddenRules.some((rule) => normalizeHost(rule) !== normalizeHost(tabState.host));
  const pdfInfo = tabState.pdfInfo;
  const isVideo = Boolean(tabState.isYouTube || tabState.videoPlatform);
  const scene = resolvePopupScene({
    isDisabled,
    hasPdf: Boolean(pdfInfo),
    connected: status.connected,
    isVideo,
    pageLang: tabState.pageLang,
  });

  const connLabel = status.connected
    ? "已连接本机 Sip"
    : status.runtimeLabel || "未连接本机 Sip";
  const connClass = status.connected
    ? "ok"
    : status.runtimeMode && status.runtimeMode !== "browser-only"
      ? "ok"
      : "off";
  const pageTitleText = tabState.host || "Sip · 细品";
  const metaButtons: string[] = [];
  if (tabState.highlightCount > 0) {
    metaButtons.push(
      `<button type="button" class="site-sub-btn" data-open-tab="notes" aria-label="在侧边栏查看本页划线">${tabState.highlightCount} 条划线</button>`,
    );
  }
  if (status.connected && tabState.vocabHitCount > 0) {
    metaButtons.push(
      `<button type="button" class="site-sub-btn" data-open-tab="vocab" aria-label="在侧边栏生词本查看生词">${tabState.vocabHitCount} 个生词</button>`,
    );
  }
  if (safari && !metaButtons.length) {
    metaButtons.push(escapeHtml(status.connected ? "已连接 Sip" : status.runtimeLabel || "独立阅读"));
  }
  const pageMetaHtml = metaButtons.join(`<span class="site-sub-sep" aria-hidden="true">·</span>`);

  const focusId = document.activeElement?.id;

  let heroHtml = "";
  let menuHtml = "";

  const cloudReader = readerStatus?.cloud?.label;
  const readRow = (status.connected && (settings.voiceTts || readerStatus?.configured)) || cloudReader ? `
    <button type="button" class="menu-row" data-voice-action="${tabState.bilingualActive ? "both" : "page"}">
      <span class="mr-icon"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14"/></svg></span>
      <span class="mr-label">${tabState.bilingualActive ? "双语朗读" : "朗读这一页"}</span>
      <span class="mr-meta">${escapeHtml(cloudReader || "本机")}</span>
    </button>` : "";

  if (scene === "disabled") {
    heroHtml = `
      <div class="disabled-card">
        <div class="disabled-title">已在此网站停用 Sip</div>
        <div class="disabled-desc">${escapeHtml(tabState.host)} 上的翻译、划词与悬浮球已全部静默。</div>
        <button type="button" id="btn-enable-site" class="btn-pri">重新在此网站启用</button>
      </div>
    `;
  } else if (scene === "pdf" && pdfInfo) {
    heroHtml = `
      <button type="button" id="btn-import-pdf" class="btn-pri" ${busyPdf ? "disabled" : ""}>
        <span>${busyPdf ? "正在下载导入 PDF…" : pdfInfo.isArxiv ? "导入此 arXiv 论文到 Sip 精读" : "导入此 PDF 到 Sip 双语精读"}</span>
      </button>
    `;
    menuHtml = `
      <div class="menu-list">
        ${renderCompanionRow()}
        ${renderClipRow("收藏到 Sip")}
      </div>
    `;
  } else if (scene === "video") {
    const subOn = Boolean(settings.youtubeDualSubEnabled);
    const hasCloudMedia = !status.connected && Boolean(tabState.probedMedia?.mediaUrl);
    heroHtml = `
      <button type="button" id="btn-video-sub" class="${subOn ? "btn-pri-soft" : "btn-pri"}" aria-pressed="${subOn}">
        <span>${subOn ? "关闭视频双语字幕" : "开启视频双语字幕"}</span>
      </button>
    `;
    menuHtml = `
      <div class="menu-list">
        ${
          hasCloudMedia
            ? `<button type="button" id="btn-cloud-asr" class="menu-row" ${busyCloudAsr ? "disabled" : ""}>
                <span class="mr-icon">${ICONS.captions}</span>
                <span class="mr-label">${busyCloudAsr ? "正在云端转写…" : "云端转写当前音频"}</span>
              </button>`
            : `<button type="button" id="btn-video-asr" class="menu-row" data-voice-action="media" ${status.connected ? "" : "disabled"}>
                <span class="mr-icon">${ICONS.captions}</span>
                <span class="mr-label">生成视频字幕</span>
                ${status.connected ? "" : `<span class="mr-meta">需连接 Sip</span>`}
              </button>`
        }
        ${renderClipRow("收藏视频到 Sip")}
        ${renderCompanionRow()}
      </div>
    `;
  } else if (scene === "zh-article") {
    const clipKbd = shortcutBadge("clip-page");
    const trKbd = shortcutBadge("toggle-bilingual");
    heroHtml = `
      <button type="button" id="btn-clip" class="btn-pri" ${busyClip || sourceTabId === undefined ? "disabled" : ""}>
        <span>${busyClip ? "正在保存…" : clipFailed ? "重试保存" : "收藏到 Sip"}</span>
        ${busyClip || !clipKbd ? "" : `<span class="btn-kbd">${escapeHtml(clipKbd)}</span>`}
      </button>
    `;
    menuHtml = `
      <div class="menu-list">
        ${renderCompanionRow()}
        ${readRow}
        ${
          tabState.bilingualActive
            ? `<div class="inline-mode-wrap">${renderModeControl()}${renderTranslateTrigger()}</div>`
            : `<button type="button" id="btn-bilingual" class="menu-row">
                <span class="mr-icon">${ICONS.languages}</span>
                <span class="mr-label">双语翻译这一页</span>
                ${trKbd ? `<span class="mr-kbd">${escapeHtml(trKbd)}</span>` : ""}
              </button>`
        }
      </div>
    `;
  } else {
    const trKbd = shortcutBadge("toggle-bilingual");
    heroHtml = `
      ${
        tabState.bilingualActive
          ? renderModeControl()
          : `<button type="button" id="btn-bilingual" class="btn-pri">
              ${safari ? ICONS.languages : ""}<span>双语翻译这一页</span>
              ${trKbd ? `<span class="btn-kbd">${escapeHtml(trKbd)}</span>` : ""}
            </button>`
      }
      ${renderTranslateTrigger()}
    `;
    menuHtml = `
      <div class="menu-list">
        ${renderClipRow("收藏到 Sip")}
        ${renderCompanionRow()}
        ${readRow}
        ${
          !status.connected && tabState.probedMedia?.mediaUrl
            ? `<button type="button" id="btn-cloud-asr" class="menu-row" ${busyCloudAsr ? "disabled" : ""}>
                <span class="mr-icon">${ICONS.captions}</span>
                <span class="mr-label">${busyCloudAsr ? "正在云端转写…" : "云端转写本页音频"}</span>
              </button>`
            : ""
        }
      </div>
    `;
  }

  const showSelectionRow = scene !== "disabled" && scene !== "video";
  const showSitePrefs = scene !== "disabled" && (showSelectionRow || Boolean(tabState.host));

  app.innerHTML = `
    <div class="wrap">
      <div class="header">
        <div class="brand">
          <span class="brand-mark">
            <img src="/icon/24.png" width="24" height="24" alt="" sizes="${safari ? "32px" : "24px"}"
                 srcset="/icon/24.png 24w, /icon/32.png 32w, /icon/40.png 40w,
                         /icon/48.png 48w, /icon/64.png 64w, /icon/128.png 128w" />
            <span class="conn-dot ${connClass}" role="img" aria-label="${escapeHtml(connLabel)}"></span>
          </span>
          <div class="brand-meta">
            <span class="site-host">${escapeHtml(pageTitleText)}</span>
            ${pageMetaHtml ? `<div class="site-sub">${pageMetaHtml}</div>` : ""}
          </div>
        </div>
        <div class="header-actions">
          <button type="button" id="btn-spotlight" class="icon-btn" aria-label="搜我的 Sip 知识库（⌘⇧K）">${ICONS.search}</button>
          <button type="button" id="btn-open-options" class="icon-btn" aria-label="打开完整设置">${ICONS.gear}</button>
        </div>
      </div>

      ${
        status.connected || safari
          ? ""
          : `<div class="notice-card">
              <div class="notice-desc">${
                status.runtimeMode && status.runtimeMode !== "browser-only"
                  ? `独立模式已启用（${escapeHtml(status.runtimeLabel || "")}）。连接 Sip 桌面端可解锁书架收藏与本机语音。`
                  : "连接本机 Sip，解锁双语精读、书架收藏与本机语音。"
              }</div>
              <div class="notice-actions">
                <button type="button" id="btn-autopair" class="btn-pri btn-sm" ${busyPair ? "disabled" : ""}>
                  ${busyPair ? "连接中…" : "连接本机 Sip"}
                </button>
                <button type="button" id="btn-open-standalone" class="btn-sec btn-sm">账号与模型</button>
                <button type="button" id="btn-toggle-pair" class="btn-sec btn-sm">连接码</button>
              </div>
              ${
                pairingOpen
                  ? `<div class="pair-row">
                      <input id="pair-code" class="pair-input" placeholder="粘贴 sip://connect?url=...&token=..." />
                      <button type="button" id="btn-apply-pair" class="btn-sec btn-sm">绑定</button>
                    </div>`
                  : ""
              }
              <div class="notice-dl">
                <span>还没安装 Sip 桌面端？</span>
                <a href="https://sip.qiaomu.ai/download/" target="_blank" rel="noopener noreferrer">免费下载 →</a>
              </div>
            </div>`
      }

      ${
        (status.pendingSyncCount ?? 0) > 0
          ? `<div class="strip">
              <span class="strip-text">有 <b>${status.pendingSyncCount}</b> 条离线记录待同步</span>
              ${status.connected ? `<button type="button" id="btn-sync-now" class="strip-btn">立即同步</button>` : ""}
            </div>`
          : ""
      }

      ${
        canRestore
          ? `<div class="strip">
              <span class="strip-text">此站已隐藏悬浮球</span>
              <button type="button" id="restore-pill" class="strip-btn">${inherited ? "恢复整站" : "恢复显示"}</button>
            </div>`
          : ""
      }
      ${pillSaveError ? `<div class="msg err" role="alert">悬浮球设置未保存，请重试</div>` : ""}

      <div class="hero">${heroHtml}</div>
      ${menuHtml}

      ${
        showSitePrefs
          ? `<div class="site-prefs">
              ${showSelectionRow ? renderSelectionToolbarRow() : ""}
              ${
                tabState.host
                  ? `${
                      scene === "video"
                        ? settings.youtubeDualSubEnabled
                          ? `<label class="pref-row" for="tog-merge">
                              <span class="pref-label">智能合并碎片字幕</span>
                              <input id="tog-merge" type="checkbox" class="toggle" ${settings.smartMergeCaptions ? "checked" : ""} />
                            </label>`
                          : ""
                        : `<label class="pref-row" for="tog-auto-domain">
                            <span class="pref-label">总是翻译此站</span>
                            <input id="tog-auto-domain" type="checkbox" class="toggle" ${isAuto ? "checked" : ""} />
                          </label>`
                    }
                    <label class="pref-row" for="tog-site-enabled">
                      <span class="pref-label">在此网站启用 Sip</span>
                      <input id="tog-site-enabled" type="checkbox" class="toggle" ${!isDisabled ? "checked" : ""} />
                    </label>`
                  : ""
              }
              ${renderMorePrefsRow()}
            </div>`
          : ""
      }

      ${
        hasMissingCoreShortcut()
          ? `<div class="strip shortcut-strip">
              <span class="strip-text">快捷键未绑定或冲突</span>
              <div class="strip-actions">
                <button type="button" id="btn-shortcut-help" class="strip-link">改法</button>
                <button type="button" id="btn-shortcut-fix" class="strip-btn">去修改</button>
              </div>
            </div>`
          : ""
      }

      ${feedbackMsg ? `<div class="msg ${feedbackErr ? "err" : ""}" role="status"></div>` : ""}

      ${safari && !status.connected ? renderSafariConnection() : ""}
      <div class="popup-footer">
        <span data-pin-guide hidden></span>
        <button type="button" id="btn-popup-about" class="popup-foot-link">关于 Sip</button>
        ${
          status.connected
            ? ""
            : `<a class="popup-foot-link" href="https://sip.qiaomu.ai/download/" target="_blank" rel="noopener noreferrer">下载桌面端 →</a>`
        }
      </div>
    </div>
  `;

  if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
  const feedback = app.querySelector<HTMLElement>(".msg[role=status]");
  if (feedback) feedback.textContent = feedbackMsg;

  void showPinLink(app.querySelector<HTMLElement>("[data-pin-guide]")!);
  bindEvents(hiddenRules);
}

function bindEvents(hiddenRules: string[]): void {
  document.getElementById("btn-open-options")?.addEventListener("click", () => openOptionsPage());
  document.getElementById("btn-popup-about")?.addEventListener("click", () => openOptionsPage("#about"));
  document.getElementById("btn-more-translation")?.addEventListener("click", () => openOptionsPage("#translation"));
  document.getElementById("btn-more-selection")?.addEventListener("click", () => openOptionsPage("#translation"));
  document.getElementById("btn-more-all")?.addEventListener("click", () => openOptionsPage());
  document.getElementById("btn-shortcut-help")?.addEventListener("click", () => openOptionsPage("#general"));
  document.getElementById("btn-shortcut-fix")?.addEventListener("click", () => openShortcutsPage());

  document.getElementById("btn-spotlight")?.addEventListener("click", async () => {
    await sendBgMessage({ type: "SIP_OPEN_SPOTLIGHT" });
    window.close();
  });

  app.querySelectorAll<HTMLButtonElement>("[data-open-tab]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tab = btn.dataset.openTab as "notes" | "vocab";
      const result = await sendBgMessage<{ ok: boolean; error?: string }>({
        type: "SIP_OPEN_COMPANION",
        tabId: sourceTabId,
        windowId: activeWindowId,
        tab,
      }).catch(() => ({ ok: false, error: "无法连接扩展后台，请重试" }));
      if (result.ok) window.close();
      else showMsg(result.error || "无法打开侧边栏", true);
    });
  });

  document.getElementById("btn-autopair")?.addEventListener("click", async () => {
    busyPair = true;
    render();
    status = await sendBgMessage<BridgeStatus>({ type: "SIP_AUTO_PAIR" }).catch(() => ({
      connected: false,
      bridgeUrl: status.bridgeUrl,
      error: "扩展后台暂不可用，请重试。",
    }));
    busyPair = false;
    showMsg(status.connected ? "已连接本机 Sip" : status.error || "连接失败", !status.connected);
    if (status.connected) {
      await queryActiveTab({ type: "REFRESH_VOCAB_HIGHLIGHTS" });
    }
  });

  document.getElementById("btn-open-standalone")?.addEventListener("click", () => {
    openOptionsPage("#companion");
  });

  document.getElementById("btn-toggle-pair")?.addEventListener("click", () => {
    pairingOpen = !pairingOpen;
    render();
  });

  document.getElementById("btn-apply-pair")?.addEventListener("click", async () => {
    const input = document.getElementById("pair-code") as HTMLInputElement | null;
    const code = input?.value?.trim() ?? "";
    if (!code) return;
    status = await sendBgMessage<BridgeStatus>({ type: "SIP_APPLY_PAIR_CODE", code }).catch(() => ({
      connected: false,
      bridgeUrl: status.bridgeUrl,
      error: "扩展后台暂不可用，请重试。",
    }));
    showMsg(status.connected ? "连接码已生效" : status.error || "连接失败", !status.connected);
  });

  document.getElementById("btn-sync-now")?.addEventListener("click", async () => {
    const btn = document.getElementById("btn-sync-now") as HTMLButtonElement | null;
    if (btn) {
      btn.disabled = true;
      btn.textContent = "同步中…";
    }
    const res = await sendBgMessage<{ ok?: boolean; pushed?: number; error?: string }>({
      type: "SIP_OFFLINE_SYNC_NOW",
    }).catch(() => ({ ok: false, pushed: 0, error: "同步失败" }));
    if (res?.ok) {
      status = { ...status, pendingSyncCount: 0 };
      showMsg(`已同步 ${res.pushed ?? 0} 条离线记录`);
    } else {
      showMsg(res?.error || "同步失败", true);
    }
  });

  document.getElementById("restore-pill")?.addEventListener("click", async () => {
    const btn = document.getElementById("restore-pill") as HTMLButtonElement | null;
    if (btn) btn.disabled = true;
    const nextHidden = settings.hiddenPillDomains.filter((rule) => !hiddenRules.includes(rule));
    const result = await sendBgMessage<{ ok: boolean; settings: ExtSettings }>({
      type: "SIP_SAVE_SETTINGS",
      patch: { hiddenPillDomains: nextHidden },
    }).catch(() => null);
    pillSaveError = !result?.ok;
    if (result?.ok) settings = result.settings;
    render();
  });

  document.getElementById("btn-import-pdf")?.addEventListener("click", async () => {
    const pdfInfo = tabState.pdfInfo;
    if (!pdfInfo) return;
    busyPdf = true;
    render();
    const res = await sendBgMessage<{ ok?: boolean; error?: string }>({
      type: "SIP_IMPORT_PDF_URL",
      url: pdfInfo.pdfUrl,
      title: tabState.title || pdfInfo.suggestedTitle || "",
    }).catch((e) => ({ ok: false, error: e instanceof Error ? e.message : "导入失败" }));
    busyPdf = false;
    showMsg(res?.ok ? "已导入 Sip 书架，可双语精读" : res?.error || "导入失败", !res?.ok);
  });

  document.getElementById("btn-video-sub")?.addEventListener("click", async () => {
    const next = !settings.youtubeDualSubEnabled;
    settings = { ...settings, youtubeDualSubEnabled: next };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { youtubeDualSubEnabled: next } });
    render();
  });

  document.getElementById("btn-bilingual")?.addEventListener("click", async () => {
    const res = await queryActiveTab({ type: "TOGGLE_BILINGUAL" });
    if (res && typeof res.active === "boolean") {
      tabState.bilingualActive = res.active;
      render();
    } else {
      showMsg("当前网页暂不支持翻译，请刷新后重试", true);
    }
  });

  app.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const mode = btn.dataset.mode as BilingualDisplayMode | "off";
      if (mode === "off") {
        const res = await queryActiveTab({ type: "SET_DISPLAY_MODE", mode: "off" });
        if (res) {
          tabState.bilingualActive = false;
          render();
        } else {
          showMsg("当前网页暂不支持操作，请刷新后重试", true);
        }
        return;
      }
      settings = { ...settings, bilingualDisplayMode: mode };
      tabState.displayMode = mode;
      await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { bilingualDisplayMode: mode } });
      const res = await queryActiveTab({ type: "SET_DISPLAY_MODE", mode });
      if (res && typeof res.active === "boolean") tabState.bilingualActive = res.active;
      render();
    });
  });

  document.getElementById("btn-translate-quick")?.addEventListener("click", () => {
    quickOpen = !quickOpen;
    if (quickOpen) {
      selQuickOpen = false;
      morePrefsOpen = false;
    }
    render();
  });

  document.getElementById("btn-sel-quick")?.addEventListener("click", () => {
    selQuickOpen = !selQuickOpen;
    toolbarMinHint = false;
    if (selQuickOpen) {
      quickOpen = false;
      morePrefsOpen = false;
      selDemoVisible = true;
    }
    render();
  });

  document.getElementById("btn-more-prefs")?.addEventListener("click", () => {
    morePrefsOpen = !morePrefsOpen;
    if (morePrefsOpen) {
      quickOpen = false;
      selQuickOpen = false;
    }
    render();
  });

  app.querySelectorAll<HTMLButtonElement>("[data-selmode]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const selectionActionMode = btn.dataset.selmode as SelectionActionMode;
      settings = { ...settings, selectionActionMode };
      selDemoVisible = true;
      await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { selectionActionMode } });
      render();
    });
  });

  app.querySelectorAll<HTMLButtonElement>("[data-toolbar-item]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const item = btn.dataset.toolbarItem as SelectionToolbarAction;
      const current = normalizeSelectionToolbarItems(settings.selectionToolbarItems);
      const exists = current.includes(item);
      if (exists && current.length <= 1) {
        toolbarMinHint = true;
        render();
        return;
      }
      toolbarMinHint = false;
      const next = exists ? current.filter((x) => x !== item) : [...current, item];
      settings = { ...settings, selectionToolbarItems: next };
      await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { selectionToolbarItems: next } });
      render();
    });
  });

  app.querySelectorAll<HTMLButtonElement>("[data-vocab-style]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const raw = btn.dataset.vocabStyle as "off" | VocabHighlightStyle;
      if (raw === "off") {
        settings = { ...settings, vocabHighlightEnabled: false };
        await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { vocabHighlightEnabled: false } });
      } else {
        settings = { ...settings, vocabHighlightEnabled: true, vocabHighlightStyle: raw };
        await sendBgMessage({
          type: "SIP_SAVE_SETTINGS",
          patch: { vocabHighlightEnabled: true, vocabHighlightStyle: raw },
        });
      }
      render();
    });
  });

  document.getElementById("tog-web-highlights")?.addEventListener("change", async (ev) => {
    const webHighlightsEnabled = (ev.target as HTMLInputElement).checked;
    settings = { ...settings, webHighlightsEnabled };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { webHighlightsEnabled } });
    render();
  });

  document.getElementById("tog-show-pill")?.addEventListener("change", async (ev) => {
    const showFloatingPill = (ev.target as HTMLInputElement).checked;
    settings = { ...settings, showFloatingPill };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { showFloatingPill } });
    render();
  });

  app.querySelectorAll<HTMLButtonElement>("[data-sel-engine]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const raw = btn.dataset.selEngine ?? "";
      const selectionTranslateEngine = raw ? (raw as TranslateEngine) : null;
      settings = { ...settings, selectionTranslateEngine };
      await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { selectionTranslateEngine } });
      render();
    });
  });

  app.querySelectorAll<HTMLButtonElement>("[data-engine]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const translateEngine = btn.dataset.engine as TranslateEngine;
      settings = { ...settings, translateEngine };
      await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { translateEngine } });
      render();
    });
  });

  app.querySelectorAll<HTMLButtonElement>("[data-persona]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const translatePersona = btn.dataset.persona as TranslatePersona;
      settings = { ...settings, translatePersona };
      await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { translatePersona } });
      render();
    });
  });

  app.querySelectorAll<HTMLButtonElement>("[data-style]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const style = btn.dataset.style as BilingualStyle;
      settings = { ...settings, bilingualStyle: style };
      await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { bilingualStyle: style } });
      await queryActiveTab({ type: "SET_BILINGUAL_STYLE", style });
      render();
    });
  });

  document.getElementById("btn-companion-window")?.addEventListener("click", async () => {
    const result = await sendBgMessage<{ ok: boolean; error?: string }>({
      type: "SIP_OPEN_COMPANION_WINDOW", tabId: sourceTabId, windowId: activeWindowId,
    }).catch(() => ({ ok: false, error: "无法打开独立窗口，请使用网页伴读" }));
    if (result.ok) window.close();
    else showMsg(result.error || "请允许 Sip 访问当前网站后重试", true);
  });

  document.getElementById("btn-companion")?.addEventListener("click", async () => {
    const result = await sendBgMessage<{ ok: boolean; error?: string }>({
      type: "SIP_OPEN_COMPANION",
      tabId: sourceTabId,
      windowId: activeWindowId,
    }).catch(() => ({ ok: false, error: "无法连接扩展后台，请重试" }));
    if (result.ok) window.close();
    else showMsg(result.error || "无法打开此页的 AI 伴读", true);
  });

  document.getElementById("btn-clip")?.addEventListener("click", async () => {
    if (busyClip || sourceTabId === undefined) return;
    busyClip = true;
    feedbackMsg = "";
    render();
    const result = await sendBgMessage<ClipResult>({
      type: "SIP_CLIP_PAGE",
      tabId: sourceTabId,
      sourceUrl: tabState.url,
    }).catch(() => ({ ok: false, error: "无法连接扩展后台，请重试" }));
    busyClip = false;
    clipFailed = !result?.ok;
    if (clipFailed) {
      showMsg(result?.error || "保存失败，请重试", true);
    } else {
      window.close();
    }
  });

  app.querySelectorAll<HTMLButtonElement>("[data-voice-action]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tabs = getBrowserRuntime()?.tabs;
      if (!tabs || sourceTabId === undefined) {
        showMsg("请刷新原网页，确认已在此网站启用 Sip", true);
        return;
      }
      const action = btn.dataset.voiceAction!;
      const response = (await tabs
        .sendMessage(sourceTabId, { type: "LOCAL_VOICE", action, url: tabState.url })
        .catch(() => null)) as { ok: boolean } | null;
      if (response?.ok) window.close();
      else showMsg("请刷新原网页，确认已在此网站启用 Sip", true);
    });
  });

  document.getElementById("btn-cloud-asr")?.addEventListener("click", async () => {
    const media = tabState.probedMedia;
    if (!media?.mediaUrl || busyCloudAsr) return;
    busyCloudAsr = true;
    feedbackMsg = "";
    render();
    try {
      const res = await sendBgMessage<{
        ok?: boolean;
        cues?: Array<{ start: number; end: number; text: string }>;
        error?: string;
      }>({
        type: "SIP_CLOUD_ASR_TRANSCRIBE",
        mediaUrl: media.mediaUrl,
        language: "auto",
        contextMeta: { title: media.title, author: media.author, description: media.description },
      });
      if (res?.ok && Array.isArray(res.cues) && res.cues.length > 0) {
        const text = res.cues.map((c) => c.text).join("\n");
        await navigator.clipboard?.writeText(text).catch(() => {});
        showMsg(`转写完成（${res.cues.length} 句），已复制文字稿`);
      } else {
        showMsg(res?.error || "转写失败，请检查云端 ASR Key 或连接 Sip", true);
      }
    } catch (err) {
      showMsg(err instanceof Error ? err.message : "转写失败", true);
    } finally {
      busyCloudAsr = false;
      render();
    }
  });

  document.getElementById("tog-auto-domain")?.addEventListener("change", async (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    const currentlyAuto = matchesDomain(tabState.host, settings.autoBilingualDomains);
    if (checked === currentlyAuto) return;
    const nextList = toggleDomainInList(tabState.host, settings.autoBilingualDomains);
    settings = { ...settings, autoBilingualDomains: nextList };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { autoBilingualDomains: nextList } });
    if (checked && !tabState.bilingualActive) {
      await queryActiveTab({ type: "TOGGLE_BILINGUAL" });
      tabState.bilingualActive = true;
    }
    showMsg(checked ? `以后打开 ${tabState.host} 将自动翻译` : `已取消自动翻译 ${tabState.host}`);
  });

  document.getElementById("tog-merge")?.addEventListener("change", async (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    settings = { ...settings, smartMergeCaptions: checked };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { smartMergeCaptions: checked } });
    render();
  });

  const setSiteEnabled = async (enable: boolean) => {
    const currentlyDisabled = matchesDomain(tabState.host, settings.disabledDomains);
    if (enable && !currentlyDisabled) return;
    if (!enable && currentlyDisabled) return;
    const nextList = toggleDomainInList(tabState.host, settings.disabledDomains);
    settings = { ...settings, disabledDomains: nextList };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { disabledDomains: nextList } });
    if (!enable) tabState.bilingualActive = false;
    feedbackMsg = "";
    render();
  };

  document.getElementById("tog-site-enabled")?.addEventListener("change", (ev) => {
    void setSiteEnabled((ev.target as HTMLInputElement).checked);
  });

  document.getElementById("btn-enable-site")?.addEventListener("click", () => {
    void setSiteEnabled(true);
  });
}

// -- Safari 默认不一定让 Tab 停在按钮。方向键只在阅读操作内移动。 --
if (safariExtension()) {
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const actions = Array.from(app.querySelectorAll<HTMLButtonElement>(
      ".hero > button, .menu-list .menu-row, #btn-companion-window",
    )).filter(button => !button.disabled && button.getClientRects().length);
    const current = actions.findIndex(button => button === document.activeElement);
    if (!actions.length || (current === -1 && document.activeElement !== document.body)) return;
    const next = event.key === "ArrowDown" ? current + 1 : current < 0 ? actions.length - 1 : current - 1;
    event.preventDefault();
    actions[(next + actions.length) % actions.length].focus();
  });
}

async function init(): Promise<void> {
  const api = getBrowserRuntime();
  const commandsApi = (getBrowserRuntime() as { commands?: { getAll?: () => Promise<Array<{ name?: string; shortcut?: string }>> } } | undefined)?.commands;
  const [st, cfg, tabs, cmds, tts] = await Promise.all([
    sendBgMessage<BridgeStatus>({ type: "SIP_STATUS", force: true }).catch(() => ({
      connected: false,
      bridgeUrl: "http://127.0.0.1:41937",
      error: "后台服务暂未就绪",
    })),
    sendBgMessage<ExtSettings>({ type: "SIP_GET_SETTINGS" }).catch(() => settings),
    api?.tabs?.query ? api.tabs.query({ active: true, currentWindow: true }) : Promise.resolve([]),
    typeof commandsApi?.getAll === "function" ? commandsApi.getAll().catch(() => null) : Promise.resolve(null),
    sendBgMessage<TtsStatus>({ type: "SIP_TTS_STATUS" }).catch(() => null),
  ]);
  readerStatus = tts;
  if (Array.isArray(cmds)) {
    commandsApiAvailable = true;
    liveShortcuts = {};
    for (const c of cmds) {
      if (!c?.name) continue;
      const shortcut = (c.shortcut || "").trim();
      const parsed = safariExtension() ? parseCommandShortcut(shortcut, true) : null;
      liveShortcuts[c.name] = parsed ? formatShortcut(parsed, true) : shortcut;
    }
  }
  status = st;
  settings = { ...DEFAULT_EXT_SETTINGS, ...cfg };
  const activeTab = (tabs as Array<{ id?: number; url?: string; title?: string; windowId?: number }>)[0];
  sourceTabId = activeTab?.id;
  activeWindowId = activeTab?.windowId;
  const url = activeTab?.url ?? "";
  const title = activeTab?.title ?? "";
  const urlPdf = detectPdfOrArxivUrl(url);

  let ts: Record<string, unknown> | null = null;
  let probedMedia: TabState["probedMedia"] = null;
  if (typeof activeTab?.id === "number" && api?.tabs?.sendMessage) {
    const [tabStateRes, mediaRes] = await Promise.all([
      api.tabs.sendMessage(activeTab.id, { type: "GET_TAB_STATE" }).catch(() => null),
      api.tabs.sendMessage(activeTab.id, { type: "PROBE_PAGE_MEDIA" }).catch(() => null),
    ]);
    ts = tabStateRes as Record<string, unknown> | null;
    probedMedia = (mediaRes as { media?: TabState["probedMedia"] } | null)?.media ?? null;
  }

  let fallbackHost = "";
  if (url && /^https?:\/\//i.test(url)) {
    try {
      fallbackHost = normalizeHost(new URL(url).hostname);
    } catch {
      fallbackHost = "";
    }
  }

  const rawLang = ts?.pageLang;
  tabState = {
    host: String(ts?.host || fallbackHost),
    url,
    title,
    bilingualActive: Boolean(ts?.bilingualActive),
    displayMode: (ts?.displayMode as BilingualDisplayMode) ?? settings.bilingualDisplayMode,
    highlightCount: Number(ts?.highlightCount ?? 0),
    vocabHitCount: Number(ts?.vocabHitCount ?? 0),
    isYouTube: Boolean(ts?.isYouTube),
    videoPlatform: (ts?.videoPlatform as string | null) ?? null,
    pdfInfo: (ts?.pdfInfo as PdfDetectResult | null) ?? urlPdf,
    isAutoDomain: Boolean(ts?.isAutoDomain),
    isDisabledDomain: Boolean(ts?.isDisabledDomain),
    pageLang: rawLang === "zh" ? "zh" : "non-zh",
    probedMedia,
  };
  render();
}

if (location.search === "?files") filePage();
else void init();
