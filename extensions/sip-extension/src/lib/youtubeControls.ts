/**
 * [INPUT]: 播放器传入字幕层、偏好、精学状态与回调。storage 负责持久化，sipMark 提供歪头橘猫矢量标志。
 * [OUTPUT]: 在 YouTube 控制栏渲染「🐱 双语」品牌胶囊，点击展开 Dark Glass 双页控制台（精学 / 样式），支持慢快倍速与 0.05× 微调、真实色点色板、超细滑块与实时预览。提供可嵌入微岛的持久拖动手柄。
 * [POS]: 播放器持有一份控件。字幕换句不重建面板与手柄，保留焦点和拖动状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ExtSettings } from "./types.ts";
import { cbIcon } from "./companionPresentation.ts";
import { loadWenKai } from "./companionReading.ts";
import { sipMark } from "./sipMark.ts";
import { sendBgMessage } from "./storage.ts";

type Style = NonNullable<ExtSettings["youtubeStyle"]>;

export interface YoutubeLearningState {
  blurZh: boolean;
  clozeMode: boolean;
  loopCue: boolean;
  transcriptOpen: boolean;
  playbackRate: number;
  localCues: boolean;
}

export interface YoutubeLearningActions {
  onToggleBlur: () => void;
  onToggleCloze: () => void;
  onToggleLoop: () => void;
  onToggleTranscript: () => void;
  onSetSpeed: (rate: number) => void;
  onTranscribe: () => void;
  onClip: () => void;
}

const defaults: Style = {
  mode: "dual",
  font: "sans",
  reverse: false,
  source: 20,
  target: 18,
  color: "white",
  background: 64,
  x: 50,
  y: 94,
};

const fonts = {
  sans: '"Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
  serif: 'Georgia, "Noto Serif SC", "Source Han Serif SC", serif',
  kai: '"Sip WenKai", "LXGW WenKai", serif',
};

const colors = { white: "#ffffff", gold: "#ffd54f", mint: "#86efac" };
const SPEED_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

export function formatSpeedLabel(rate: number): string {
  const rounded = Math.round(rate * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded}.0×` : `${rounded}×`;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(n)));
const clampSpeed = (n: number) => Math.min(3, Math.max(0.25, Math.round(n * 20) / 20));

const iconEyeOff = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`;
const iconRepeat = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>`;
const iconSubtitles = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="14" x="3" y="5" rx="2" ry="2"/><path d="M7 15h4M15 15h2M7 11h2M13 11h4"/></svg>`;
const iconMic = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5"/></svg>`;
const iconPen = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`;

const rangeRow = (key: string, label: string, min: number, max: number) =>
  `<label class="slider-row"><span class="row-lbl">${label}</span><input type="range" min="${min}" max="${max}" data-field="${key}"><output></output></label>`;

const segGroup = (key: string, label: string, items: string[][]) =>
  `<div class="row"><span class="row-lbl">${label}</span><div class="seg" role="group" aria-label="${label}">${items.map(([v, l]) => `<button type="button" data-key="${key}" data-value="${v}">${l}</button>`).join("")}</div></div>`;

const swatchItems: Array<[keyof typeof colors, string]> = [
  ["white", "白色"],
  ["gold", "金黄"],
  ["mint", "薄荷"],
];

const panel = `<style>
:host {
  all: initial;
  color-scheme: dark;
  color: rgba(255, 255, 255, 0.94);
  font: 12.5px/1.45 "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
}
* { box-sizing: border-box; }
button, input { font: inherit; color: inherit; margin: 0; }
button { cursor: pointer; background: none; border: 0; }
button:focus-visible, input:focus-visible { outline: 2px solid #fb923c; outline-offset: 2px; }

section {
  background: rgba(18, 18, 22, 0.86);
  backdrop-filter: blur(22px);
  -webkit-backdrop-filter: blur(22px);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 16px;
  padding: 12px 14px 11px;
  box-shadow: 0 20px 48px rgba(0, 0, 0, 0.56), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  overflow-y: auto;
  max-height: 100%;
  overscroll-behavior: contain;
}

header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 11px;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: rgba(255, 255, 255, 0.96);
  flex-shrink: 0;
}
.brand svg { border-radius: 4px; display: block; }
.tabs {
  display: inline-flex;
  padding: 2px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.06);
  gap: 2px;
}
.tab {
  height: 24px;
  padding: 0 12px;
  border-radius: 7px;
  font-size: 12px;
  font-weight: 500;
  color: rgba(255, 255, 255, 0.62);
  transition: background-color 0.14s ease, color 0.14s ease;
}
.tab:hover { color: rgba(255, 255, 255, 0.9); }
.tab[aria-selected="true"] {
  background: rgba(255, 255, 255, 0.16);
  color: #fff;
  font-weight: 600;
}
.icon-close {
  width: 26px;
  height: 26px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: rgba(255, 255, 255, 0.62);
  transition: background-color 0.12s ease, color 0.12s ease;
  flex-shrink: 0;
}
.icon-close:hover { background: rgba(255, 255, 255, 0.12); color: #fff; }
.icon-close:active { opacity: 0.72; }

.pane[hidden] { display: none; }
.pane { display: flex; flex-direction: column; gap: 11px; }

.row {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 28px;
}
.row-lbl {
  width: 52px;
  flex: none;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.62);
  white-space: nowrap;
}
.sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.sec-title {
  font-size: 11.5px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.6);
  letter-spacing: 0.02em;
}

.seg {
  flex: 1;
  display: flex;
  padding: 2.5px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.05);
  gap: 2px;
}
.seg button {
  flex: 1;
  height: 24px;
  border-radius: 6.5px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.68);
  transition: background-color 0.12s ease, color 0.12s ease;
  white-space: nowrap;
}
.seg button:hover { color: #fff; background: rgba(255, 255, 255, 0.06); }
.seg button[aria-pressed="true"] {
  background: rgba(255, 255, 255, 0.18);
  color: #fff;
  font-weight: 600;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12);
}

/* Playback Speed */
.stepper {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  padding: 2px;
}
.step-btn {
  width: 22px;
  height: 20px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.82);
  transition: background-color 0.12s ease;
}
.step-btn:hover { background: rgba(255, 255, 255, 0.14); color: #fff; }
.step-btn:active { opacity: 0.72; }
.speed-readout {
  min-width: 44px;
  height: 20px;
  padding: 0 5px;
  border-radius: 5px;
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: rgba(255, 255, 255, 0.92);
  transition: background-color 0.12s ease, color 0.12s ease;
}
.speed-readout:hover { background: rgba(255, 255, 255, 0.1); }
.speed-readout.custom { color: #ffab6e; }

.speed-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 4px;
}
.speed-pill {
  height: 28px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.06);
  color: rgba(255, 255, 255, 0.78);
  font-size: 11.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}
.speed-pill:hover { background: rgba(255, 255, 255, 0.13); color: #fff; }
.speed-pill:active { opacity: 0.75; }
.speed-pill[aria-pressed="true"] {
  background: #e96f1a;
  border-color: #e96f1a;
  color: #fff;
  font-weight: 600;
}

/* Learning mode cards */
.learn-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}
.learn-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 9px 6px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.08);
  color: rgba(255, 255, 255, 0.8);
  font-size: 11.5px;
  font-weight: 500;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.learn-card:hover { background: rgba(255, 255, 255, 0.11); color: #fff; }
.learn-card:active { opacity: 0.76; }
.learn-card[aria-pressed="true"] {
  background: rgba(233, 111, 26, 0.2);
  border-color: rgba(233, 111, 26, 0.58);
  color: #ffb07a;
  font-weight: 600;
}

/* Style tab preview */
.preview {
  padding: 12px 10px;
  text-align: center;
  border-radius: 11px;
  background: linear-gradient(180deg, rgba(30, 32, 38, 0.94), rgba(14, 15, 19, 0.96));
  border: 1px solid rgba(255, 255, 255, 0.08);
  overflow-wrap: anywhere;
  line-height: 1.35;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.85);
}
.preview span {
  display: inline-block;
  padding: 4px 11px;
  border-radius: 6px;
}

/* Real color swatches */
.swatches {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 8px;
}
.swatch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 9px 0 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.07);
  color: rgba(255, 255, 255, 0.72);
  font-size: 11.5px;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.swatch:hover { background: rgba(255, 255, 255, 0.12); color: #fff; }
.swatch[aria-pressed="true"] {
  background: rgba(255, 255, 255, 0.14);
  border-color: rgba(233, 111, 26, 0.65);
  color: #fff;
  font-weight: 600;
}
.dot {
  width: 14px;
  height: 14px;
  border-radius: 999px;
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.2);
  flex-shrink: 0;
}
.swatch[aria-pressed="true"] .dot {
  box-shadow: 0 0 0 2px #16161a, 0 0 0 3.5px #e96f1a;
}

/* Custom ultra-slim range sliders */
.slider-row {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 24px;
}
.slider-row input[type="range"] {
  -webkit-appearance: none;
  appearance: none;
  flex: 1;
  min-width: 0;
  height: 3px;
  border-radius: 999px;
  background: linear-gradient(
    to right,
    #e96f1a 0%,
    #e96f1a var(--pct, 50%),
    rgba(255, 255, 255, 0.16) var(--pct, 50%),
    rgba(255, 255, 255, 0.16) 100%
  );
  outline: none;
  cursor: pointer;
}
.slider-row input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 12px;
  height: 12px;
  border-radius: 999px;
  background: #ffffff;
  border: 1.5px solid #e96f1a;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.45);
  transition: box-shadow 0.12s ease;
}
.slider-row input[type="range"]::-webkit-slider-thumb:hover {
  box-shadow: 0 0 0 3px rgba(233, 111, 26, 0.28), 0 1px 4px rgba(0, 0, 0, 0.45);
}
.slider-row input[type="range"]::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border-radius: 999px;
  background: #ffffff;
  border: 1.5px solid #e96f1a;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.45);
}
.slider-row output {
  width: 36px;
  text-align: right;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: rgba(255, 255, 255, 0.72);
  flex-shrink: 0;
}

.status {
  min-height: 0;
  font-size: 11.5px;
  color: #ffb07a;
  text-align: center;
}
.status:empty { display: none; }

footer[hidden] { display: none; }
footer {
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px solid rgba(255, 255, 255, 0.09);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}
.foot-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: 7px;
  font-size: 11.5px;
  color: rgba(255, 255, 255, 0.74);
  transition: background-color 0.12s ease, color 0.12s ease;
  white-space: nowrap;
}
.foot-btn:hover { background: rgba(255, 255, 255, 0.1); color: #fff; }
.foot-btn:active { opacity: 0.75; }
.foot-btn.accent { color: #ffab6e; }
.foot-btn.active { color: #ffab6e; background: rgba(233, 111, 26, 0.16); }
</style>
<section role="dialog" aria-label="Sip 字幕与精学">
  <header>
    <span class="brand">${sipMark(17)}<span>Sip</span></span>
    <div class="tabs" role="tablist" aria-label="控制台分页">
      <button type="button" class="tab" role="tab" data-tab="study" aria-selected="true">精学</button>
      <button type="button" class="tab" role="tab" data-tab="style" aria-selected="false">样式</button>
    </div>
    <button type="button" class="icon-close" data-act="close" aria-label="关闭设置">${cbIcon("x", 15)}</button>
  </header>

  <div class="pane" data-pane="study" role="tabpanel">
    ${segGroup("mode", "显示", [
      ["dual", "双语"],
      ["original", "原文"],
      ["translation", "译文"],
      ["off", "关闭"],
    ])}

    <div>
      <div class="sec-head">
        <span class="sec-title">播放倍速</span>
        <div class="stepper" role="group" aria-label="微调倍速">
          <button type="button" class="step-btn" data-speed-step="-0.05" aria-label="减速">−</button>
          <button type="button" class="speed-readout" data-speed-set="1" aria-label="重置为 1.0 倍速">1.0×</button>
          <button type="button" class="step-btn" data-speed-step="0.05" aria-label="加速">+</button>
        </div>
      </div>
      <div class="speed-grid" role="group" aria-label="快捷倍速">
        ${SPEED_PRESETS.map(
          (r) => `<button type="button" class="speed-pill" data-speed-set="${r}" aria-pressed="${r === 1}">${r === 1 ? "1.0×" : `${r}×`}</button>`,
        ).join("")}
      </div>
    </div>

    <div>
      <div class="sec-head"><span class="sec-title">精学模式</span></div>
      <div class="learn-grid">
        <button type="button" class="learn-card" data-learn="blur" aria-pressed="false">${iconEyeOff}<span>模糊中文</span></button>
        <button type="button" class="learn-card" data-learn="cloze" aria-pressed="false">${iconPen}<span>挖空听写</span></button>
        <button type="button" class="learn-card" data-learn="loop" aria-pressed="false">${iconRepeat}<span>单句循环</span></button>
      </div>
    </div>
  </div>

  <div class="pane" data-pane="style" role="tabpanel" hidden>
    <div class="preview"><span></span></div>
    ${segGroup("font", "字体", [
      ["sans", "黑体"],
      ["serif", "宋体"],
      ["kai", "文楷"],
    ])}
    ${segGroup("reverse", "顺序", [
      ["false", "原文在上"],
      ["true", "译文在上"],
    ])}
    <div class="row">
      <span class="row-lbl">译文色</span>
      <div class="swatches" role="group" aria-label="译文颜色">
        ${swatchItems
          .map(
            ([id, lbl]) =>
              `<button type="button" class="swatch" data-key="color" data-value="${id}" aria-pressed="false" aria-label="${lbl}"><span class="dot" style="background:${colors[id]};"></span><span>${lbl}</span></button>`,
          )
          .join("")}
      </div>
    </div>
    ${rangeRow("source", "原文字号", 13, 34)}
    ${rangeRow("target", "译文字号", 13, 34)}
    ${rangeRow("background", "背景浓度", 0, 95)}
    ${rangeRow("y", "垂直位置", 0, 100)}
  </div>

  <div class="status" role="status"></div>

  <footer data-foot="study">
    <button type="button" class="foot-btn" data-learn="transcript">${iconSubtitles}<span>字幕栏</span></button>
    <button type="button" class="foot-btn" data-act="clip">${cbIcon("scissors", 13)}<span>剪藏视频</span></button>
    <button type="button" class="foot-btn" data-learn="transcribe">${iconMic}<span>本机转写</span></button>
  </footer>
  <footer data-foot="style" hidden>
    <button type="button" class="foot-btn" data-act="center">位置复原</button>
    <button type="button" class="foot-btn" data-act="reset">恢复默认</button>
    <button type="button" class="foot-btn accent" data-act="more">更多设置 ↗</button>
  </footer>
</section>`;

export class YoutubeControls {
  private style = { ...defaults };
  private enabled = true;
  private activeTab: "study" | "style" = "study";
  private learning: YoutubeLearningState = {
    blurZh: false,
    clozeMode: false,
    loopCue: false,
    transcriptOpen: false,
    playbackRate: 1,
    localCues: false,
  };
  private button = document.createElement("button");
  private host = document.createElement("div");
  private root = this.host.attachShadow({ mode: "closed" });
  readonly gripElement = document.createElement("button");
  private dragging = false;
  private editing = false;
  private pending = 0;
  private scale = 1;
  private observer: MutationObserver;
  private bounds: ResizeObserver;
  private overlay: HTMLElement;
  private readonly actions: YoutubeLearningActions;

  constructor(
    player: HTMLElement,
    overlay: HTMLElement,
    actions: YoutubeLearningActions,
  ) {
    this.overlay = overlay;
    this.actions = actions;
    this.button.type = "button";
    this.button.setAttribute("aria-label", "Sip 字幕与精学");
    this.button.setAttribute("aria-expanded", "false");
    this.button.innerHTML = `<span class="sip-yt-pill">${sipMark(15)}<span class="sip-yt-pill-label">双语</span></span>`;
    this.host.className = "sip-ext-root sip-yt-settings";
    this.host.hidden = true;
    this.root.innerHTML = panel;
    player.append(this.host);

    const place = () => {
      const controls =
        player.querySelector(".ytp-right-controls-left") ?? player.querySelector(".ytp-right-controls");
      const target = controls ?? player;
      if (this.button.parentElement === target) return;
      this.button.className = "sip-ext-root sip-yt-entry " + (controls ? "ytp-button" : "floating");
      target.prepend(this.button);
    };
    place();

    this.bounds = new ResizeObserver(() =>
      this.overlay.style.setProperty("--yt-toolbar-width", Math.max(100, player.clientWidth - 32) + "px"),
    );
    this.bounds.observe(player);
    this.observer = new MutationObserver(() => {
      if (!this.button.isConnected || this.button.parentElement === player) place();
    });
    this.observer.observe(player, { childList: true, subtree: true });

    this.button.onclick = (e) => {
      e.stopPropagation();
      if (e.isTrusted) this.toggle();
    };

    this.root.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      const btn = (e.target as Element).closest("button");
      if (!btn) return;
      const { act, key, value, tab, learn, speedSet, speedStep } = btn.dataset;
      if (tab === "study" || tab === "style") {
        this.switchTab(tab);
        return;
      }
      if (act === "close") return this.toggle(false);
      if (act === "clip") {
        this.toggle(false);
        this.actions.onClip();
        return;
      }
      if (act === "more") {
        void sendBgMessage({ type: "SIP_OPEN_OPTIONS_MEDIA" });
        return;
      }
      if (speedSet !== undefined) {
        this.actions.onSetSpeed(clampSpeed(Number(speedSet)));
        return;
      }
      if (speedStep !== undefined) {
        this.actions.onSetSpeed(clampSpeed(this.learning.playbackRate + Number(speedStep)));
        return;
      }
      if (learn === "blur") return this.actions.onToggleBlur();
      if (learn === "cloze") return this.actions.onToggleCloze();
      if (learn === "loop") return this.actions.onToggleLoop();
      if (learn === "transcript") return this.actions.onToggleTranscript();
      if (learn === "transcribe") {
        this.toggle(false);
        this.actions.onTranscribe();
        return;
      }
      if (act === "center") Object.assign(this.style, { x: 50, y: 94 });
      if (act === "reset") {
        this.style = { ...defaults };
        this.scale = 1;
        this.enabled = true;
      }
      if (key === "mode") this.enabled = value !== "off";
      if (key && value !== "off") {
        Object.assign(this.style, { [key]: key === "reverse" ? value === "true" : value });
      }
      this.paint();
      this.save();
    });

    this.root.addEventListener("input", (e) => {
      const slider = e.target as HTMLInputElement;
      if (!e.isTrusted || !slider.dataset.field) return;
      this.editing = true;
      if (["source", "target"].includes(slider.dataset.field)) this.scale = 1;
      Object.assign(this.style, { [slider.dataset.field]: Number(slider.value) });
      this.paint();
    });

    const commit = () => {
      if (this.editing) {
        this.editing = false;
        this.save();
      }
    };
    this.root.addEventListener("change", commit);
    this.root.addEventListener("pointerup", commit);
    this.root.addEventListener("focusout", commit);

    for (const event of ["mousedown", "pointerdown", "click", "dblclick", "keyup", "wheel"]) {
      this.host.addEventListener(event, (e) => e.stopPropagation());
    }
    this.host.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") this.toggle(false);
    });
    document.addEventListener("pointerdown", this.outside, true);
    document.addEventListener("keydown", this.escape, true);

    // Persistent drag grip embedded at the start of the top micro-island
    const grip = this.gripElement;
    grip.type = "button";
    grip.className = "sip-yt-grip";
    grip.setAttribute("data-tip", "拖动位置 · 双击复原");
    grip.setAttribute("aria-label", "移动字幕，可使用方向键");
    grip.innerHTML =
      '<svg width="12" height="14" viewBox="0 0 12 14" fill="currentColor" aria-hidden="true">' +
      [3.5, 8.5]
        .map(
          (x) =>
            `<circle cx="${x}" cy="3" r="1.15"/><circle cx="${x}" cy="7" r="1.15"/><circle cx="${x}" cy="11" r="1.15"/>`,
        )
        .join("") +
      "</svg>";

    let origin = { x: 0, y: 0, left: 0, top: 0 };
    grip.onpointerdown = (e) => {
      if (e.button !== 0 || !e.isTrusted) return;
      e.preventDefault();
      e.stopPropagation();
      origin = { x: e.clientX, y: e.clientY, left: this.style.x, top: this.style.y };
      this.dragging = true;
      overlay.classList.add("dragging");
      grip.setPointerCapture(e.pointerId);
    };
    grip.onpointermove = (e) => {
      if (!this.dragging || !grip.hasPointerCapture(e.pointerId)) return;
      this.style.x = clamp(
        origin.left +
          (100 * (e.clientX - origin.x)) / Math.max(1, player.clientWidth - overlay.offsetWidth - 24),
        0,
        100,
      );
      this.style.y = clamp(
        origin.top +
          (100 * (e.clientY - origin.y)) / Math.max(1, player.clientHeight - overlay.offsetHeight - 96),
        0,
        100,
      );
      this.paint();
    };
    grip.onlostpointercapture = () => {
      if (this.dragging) {
        this.dragging = false;
        overlay.classList.remove("dragging");
        this.save();
      }
    };
    grip.onkeydown = (e) => {
      const delta: Record<string, number[]> = {
        ArrowUp: [0, -3],
        ArrowDown: [0, 3],
        ArrowLeft: [-3, 0],
        ArrowRight: [3, 0],
      };
      if (!delta[e.key]) return;
      e.preventDefault();
      e.stopPropagation();
      this.style.x = clamp(this.style.x + delta[e.key][0], 0, 100);
      this.style.y = clamp(this.style.y + delta[e.key][1], 0, 100);
      this.paint();
      this.save();
    };
    grip.ondblclick = (e) => {
      e.stopPropagation();
      this.style.x = 50;
      this.style.y = 94;
      this.paint();
      this.save();
    };
    for (const event of ["click", "mousedown", "mouseup"]) {
      grip.addEventListener(event, (e) => e.stopPropagation());
    }
  }

  private outside = (e: Event) => {
    if (!this.host.hidden && !e.composedPath().includes(this.host) && !e.composedPath().includes(this.button)) {
      this.toggle(false, false);
    }
  };
  private escape = (e: KeyboardEvent) => {
    if (!this.host.hidden && e.key === "Escape") {
      e.stopPropagation();
      e.preventDefault();
      this.toggle(false);
    }
  };

  switchTab(tab: "study" | "style") {
    this.activeTab = tab;
    this.root.querySelectorAll<HTMLButtonElement>(".tab").forEach((el) => {
      el.setAttribute("aria-selected", String(el.dataset.tab === tab));
    });
    this.root.querySelectorAll<HTMLElement>("[data-pane]").forEach((el) => {
      el.hidden = el.dataset.pane !== tab;
    });
    this.root.querySelectorAll<HTMLElement>("[data-foot]").forEach((el) => {
      el.hidden = el.dataset.foot !== tab;
    });
  }

  toggle(open = this.host.hidden, focus = true) {
    this.host.hidden = !open;
    this.overlay.classList.toggle("settings-open", open);
    this.button.setAttribute("aria-expanded", String(open));
    if (open) {
      this.paintLearning();
      this.root.querySelector<HTMLButtonElement>("[data-act=close]")?.focus({ preventScroll: true });
    } else if (focus) {
      this.button.focus({ preventScroll: true });
    }
  }

  syncLearning(state: YoutubeLearningState) {
    this.learning = { ...state };
    this.paintLearning();
  }

  update(raw: ExtSettings["youtubeStyle"], scale: number, enabled: boolean) {
    if (this.dragging || this.editing || this.pending) return;
    this.enabled = enabled;
    this.scale = scale;
    const base = { ...defaults, ...raw };
    this.style = {
      ...base,
      source: clamp(base.source * scale, 13, 34),
      target: clamp(base.target * scale, 13, 34),
    };
    this.paint();
  }

  private paintLearning() {
    const l = this.learning;
    const rate = Math.round(l.playbackRate * 100) / 100;
    const readout = this.root.querySelector<HTMLButtonElement>(".speed-readout");
    if (readout) {
      readout.textContent = formatSpeedLabel(rate);
      readout.classList.toggle("custom", Math.abs(rate - 1) > 0.001);
    }
    this.root.querySelectorAll<HTMLButtonElement>(".speed-pill").forEach((btn) => {
      const target = Number(btn.dataset.speedSet);
      btn.setAttribute("aria-pressed", String(Math.abs(rate - target) < 0.001));
    });
    const setPressed = (sel: string, on: boolean) => {
      this.root.querySelector(sel)?.setAttribute("aria-pressed", String(on));
    };
    setPressed("[data-learn='blur']", l.blurZh);
    setPressed("[data-learn='cloze']", l.clozeMode);
    setPressed("[data-learn='loop']", l.loopCue);
    this.root.querySelector("[data-learn='transcript']")?.classList.toggle("active", l.transcriptOpen);
    this.root.querySelector("[data-learn='transcribe']")?.classList.toggle("active", l.localCues);
  }

  private paint() {
    const s = this.style;
    const layer = this.overlay;
    layer.hidden = !this.enabled;
    layer.style.setProperty("--yt-align", s.x + "%");
    layer.dataset.mode = s.mode;
    layer.dataset.reverse = String(s.reverse);
    layer.dataset.top = String(s.y < 40);
    if (s.font === "kai") loadWenKai(document);
    const font = fonts[s.font] || fonts.sans;
    const bg = `rgba(10,12,15,${s.background / 100})`;
    for (const [key, value] of Object.entries({
      font,
      bg,
      color: colors[s.color],
      source: s.source + "px",
      target: s.target + "px",
    })) {
      layer.style.setProperty("--sip-yt-" + key, value);
    }
    layer.style.left = `calc(${s.x}% + ${12 - 0.24 * s.x}px)`;
    layer.style.top = `calc(${s.y}% + ${28 - 0.96 * s.y}px)`;
    layer.style.transform = `translate(-${s.x}%, -${s.y}%)`;

    this.button.classList.toggle("off", !this.enabled);
    const labelEl = this.button.querySelector(".sip-yt-pill-label");
    if (labelEl) {
      labelEl.textContent = this.enabled
        ? { dual: "双语", original: "原文", translation: "译文" }[s.mode]
        : "字幕";
    }

    this.root.querySelectorAll<HTMLButtonElement>("[data-key]").forEach((b) => {
      const key = b.dataset.key as keyof Style;
      b.setAttribute(
        "aria-pressed",
        String(b.dataset.value === (key === "mode" && !this.enabled ? "off" : String(s[key]))),
      );
    });
    this.root.querySelectorAll<HTMLInputElement>("input[type='range']").forEach((input) => {
      const key = input.dataset.field as keyof Style;
      const min = Number(input.min);
      const max = Number(input.max);
      const val = Number(s[key]);
      input.value = String(val);
      const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
      input.style.setProperty("--pct", `${pct.toFixed(1)}%`);
      input.nextElementSibling!.textContent =
        input.value + (key === "target" || key === "source" ? "px" : "%");
    });

    const preview = this.root.querySelector<HTMLElement>(".preview span")!;
    preview.style.background = bg;
    preview.style.fontFamily = font;
    preview.replaceChildren();
    for (const isZh of [s.reverse, !s.reverse]) {
      if (s.mode === (isZh ? "original" : "translation")) continue;
      const line = document.createElement("div");
      line.textContent = isZh ? "留意每一个细节。" : "Notice the details.";
      line.style.fontSize = (isZh ? s.target : s.source) + "px";
      line.style.color = isZh ? colors[s.color] : "#fff";
      preview.append(line);
    }
    this.paintLearning();
  }

  private save() {
    this.pending++;
    const { source, target } = this.style;
    const patch = {
      youtubeStyle: { ...this.style, source: source / this.scale, target: target / this.scale },
      youtubeDualSubEnabled: this.enabled,
      youtubeFontScale: this.scale,
    };
    void sendBgMessage<{ ok: boolean }>({ type: "SIP_SAVE_SETTINGS", patch })
      .then((res) => {
        if (!res?.ok) throw new Error();
        this.root.querySelector(".status")!.textContent = "";
      })
      .catch(() => {
        this.root.querySelector(".status")!.textContent = "设置未保存，请重试";
      })
      .finally(() => this.pending--);
  }

  dispose() {
    document.removeEventListener("pointerdown", this.outside, true);
    document.removeEventListener("keydown", this.escape, true);
    this.bounds.disconnect();
    this.observer.disconnect();
    this.gripElement.remove();
    this.overlay.classList.remove("dragging");
    this.host.remove();
    this.button.remove();
  }
}
