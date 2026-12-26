/**
 * [INPUT]: 字幕控制器创建的播放器容器、字幕浮层和精简微岛控件。
 * [OUTPUT]: YouTube 文字与极简微岛分层（180ms 悬停延迟、内联拖动手柄、字幕图标、AI 伴读暖橙按钮与状态感知退出胶囊），以及「🐱 双语」品牌控制栏胶囊样式。
 * [POS]: 集中维护字幕外观、微岛提示和品牌入口显隐。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
const YT_STYLE_ID = "sip-ext-yt-style";
export const YT_OVERLAY_ID = "sip-ext-yt-overlay";
export const HIDE_NATIVE_CLASS = "sip-yt-hide-native";

export function ensureYtStyles(): void {
  if (document.getElementById(YT_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = YT_STYLE_ID;
  style.textContent = `
    .${HIDE_NATIVE_CLASS} .ytp-caption-window-container,
    .${HIDE_NATIVE_CLASS} .bpx-player-subtitle-panel-major-group,
    .${HIDE_NATIVE_CLASS} .player-timedtext-text-container {
      opacity: 0 !important;
      pointer-events: none !important;
    }
    #${YT_OVERLAY_ID} {
      position: absolute;
      left: 50%;
      bottom: 68px;
      transform: translateX(-50%);
      z-index: 60;
      max-width: 96%;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
      pointer-events: auto;
      text-align: center;
      --sip-yt-scale: 1;
    }
    .sip-yt-box {
      background: rgba(18, 16, 14, 0.82);
      backdrop-filter: blur(10px);
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 12px;
      padding: 8px 16px;
      color: #fff;
      font-family: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
      box-shadow: 0 8px 28px rgba(0, 0, 0, 0.36);
    }
    .sip-yt-en {
      font-size: calc(19px * var(--sip-yt-scale, 1));
      line-height: 1.44;
      font-weight: 500;
      letter-spacing: 0.01em;
    }
    .sip-yt-word {
      cursor: pointer;
      border-radius: 4px;
      padding: 0 1px;
      transition: background-color 0.12s ease;
    }
    .sip-yt-word:hover { background: rgba(233, 111, 26, 0.42); }
    .sip-yt-word.saved {
      background: rgba(245, 158, 11, 0.3);
      text-decoration: underline;
      text-decoration-color: rgba(251, 191, 36, 0.88);
    }
    .sip-yt-zh {
      font-size: calc(15.5px * var(--sip-yt-scale, 1));
      line-height: 1.44;
      color: #f4efe8;
      margin-top: 3px;
      transition: filter 0.16s ease;
    }
    .sip-yt-zh.blurred { filter: blur(6px); cursor: pointer; }
    .sip-yt-zh.blurred:hover { filter: none; }

    /* 极简微岛工具条（通用 + YouTube 分层） */
    .sip-yt-bar {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 3px 5px;
      border-radius: 999px;
      background: rgba(18, 18, 22, 0.82);
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.38);
      flex-wrap: nowrap;
      white-space: nowrap;
      opacity: 0;
      transition: opacity 0.15s ease;
    }
    #${YT_OVERLAY_ID}:hover .sip-yt-bar,
    .sip-yt-bar.pinned { opacity: 1; }
    .sip-yt-sep {
      width: 1px;
      height: 13px;
      margin: 0 2px;
      background: rgba(255, 255, 255, 0.14);
      flex-shrink: 0;
    }
    .sip-yt-btn {
      position: relative;
      height: 24px;
      min-width: 24px;
      padding: 0 6px;
      border: 0;
      background: transparent;
      color: rgba(255, 255, 255, 0.88);
      border-radius: 999px;
      font: 500 11.5px/1 "Noto Sans SC", -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 3px;
      cursor: pointer;
      transition: background-color 0.12s ease, color 0.12s ease;
    }
    .sip-yt-btn.icon-only { width: 24px; padding: 0; }
    .sip-yt-btn:hover { background: rgba(255, 255, 255, 0.14); color: #fff; }
    .sip-yt-btn:active { opacity: 0.74; }
    .sip-yt-btn.active { background: #e96f1a; color: #fff; }
    .sip-yt-btn.active:hover { background: #d56213; }
    .sip-yt-btn.sip-yt-ai-btn { color: #ffbe8f; }
    .sip-yt-btn.sip-yt-ai-btn:hover { background: rgba(233, 111, 26, 0.28); color: #fff; }
    .sip-yt-pill-active {
      height: 22px;
      padding: 0 7px;
      border: 0;
      border-radius: 999px;
      background: rgba(233, 111, 26, 0.88);
      color: #fff;
      font: 600 10.8px/1 "Noto Sans SC", system-ui, sans-serif;
      font-variant-numeric: tabular-nums;
      display: inline-flex;
      align-items: center;
      gap: 3px;
      cursor: pointer;
      margin-left: 2px;
      transition: background-color 0.12s ease;
    }
    .sip-yt-pill-active:hover { background: #e96f1a; }

    /* B 站 / Netflix 兜底更多菜单 */
    .sip-yt-more-menu {
      position: absolute;
      bottom: calc(100% + 6px);
      right: 0;
      min-width: 146px;
      padding: 5px;
      border-radius: 11px;
      background: rgba(18, 18, 22, 0.9);
      backdrop-filter: blur(18px);
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 12px 30px rgba(0, 0, 0, 0.5);
      display: flex;
      flex-direction: column;
      gap: 2px;
      text-align: left;
      z-index: 65;
    }
    .sip-yt-more-menu button {
      width: 100%;
      padding: 5px 8px;
      border: 0;
      border-radius: 7px;
      background: transparent;
      color: rgba(255, 255, 255, 0.88);
      font: 500 11.5px/1.3 "Noto Sans SC", system-ui, sans-serif;
      text-align: left;
      display: flex;
      align-items: center;
      justify-content: space-between;
      cursor: pointer;
    }
    .sip-yt-more-menu button:hover { background: rgba(255, 255, 255, 0.12); color: #fff; }
    .sip-yt-more-menu button.active { color: #ffab6e; background: rgba(233, 111, 26, 0.16); }
    .sip-yt-more-row {
      display: flex;
      gap: 3px;
      padding: 2px 4px;
    }
    .sip-yt-more-row button {
      justify-content: center;
      padding: 4px 2px;
      font-size: 11px;
      background: rgba(255, 255, 255, 0.06);
    }

    /* 挖空听写输入框 */
    .sip-yt-cloze {
      display: inline-block; width: 88px; margin: 0 2px; padding: 0 5px;
      border: 1px solid rgba(255, 255, 255, 0.45); border-radius: 5px;
      background: rgba(255, 255, 255, 0.14); color: #fff; font-size: 0.92em;
      text-align: center; outline: none;
    }
    .sip-yt-cloze.ok { border-color: #4ade80; background: rgba(74, 222, 128, 0.25); color: #bbf7d0; }
    .sip-yt-cloze.err { border-color: #f87171; background: rgba(248, 113, 113, 0.24); }

    /* YouTube 舞台分层：字幕文字独立更新，微岛内嵌拖动手柄，彻底去掉底部黑耳朵 */
    #sip-ext-yt-overlay.sip-yt-stage {
      width: max-content;
      max-width: calc(100% - 32px);
      bottom: auto;
      gap: 0;
      pointer-events: none;
      text-shadow: 0 1px 3px #000b, 0 0 5px #0005;
    }
    #sip-ext-yt-overlay[hidden], .sip-yt-settings[hidden] { display: none !important; }
    .sip-yt-stage .sip-yt-box {
      box-sizing: border-box;
      max-width: 100%;
      pointer-events: auto;
      background: var(--sip-yt-bg);
      border: 0;
      border-radius: 8px;
      font-family: var(--sip-yt-font);
      padding: 6px 14px;
      box-shadow: none;
      backdrop-filter: none;
      display: flex;
      gap: 2px;
      flex-direction: column;
      overflow-wrap: anywhere;
      text-wrap: balance;
    }
    .sip-yt-stage .sip-yt-en, .sip-yt-stage .sip-yt-zh {
      font-family: inherit;
      line-height: 1.32;
      margin: 0;
      letter-spacing: 0;
      font-weight: 500;
    }
    .sip-yt-stage .sip-yt-en { font-size: var(--sip-yt-source); color: white; }
    .sip-yt-stage .sip-yt-word { padding: 0; }
    .sip-yt-stage .sip-yt-zh { font-size: var(--sip-yt-target); color: var(--sip-yt-color); }
    .sip-yt-stage[data-reverse=true] .sip-yt-zh { order: -1; }
    .sip-yt-stage[data-mode=original] .sip-yt-zh,
    .sip-yt-stage[data-mode=translation] .sip-yt-en:has(+.sip-yt-zh) { display: none; }

    .sip-yt-stage .sip-yt-bar {
      position: absolute;
      left: var(--yt-align, 50%);
      transform: translateX(calc(0% - var(--yt-align, 50%)));
      bottom: calc(100% + 5px);
      max-width: var(--yt-toolbar-width, 75vw);
      width: max-content;
      pointer-events: none;
      opacity: 0;
      visibility: hidden;
      transition: opacity 0.14s ease, visibility 0s linear 0.14s;
      text-shadow: none;
    }
    .sip-yt-stage .sip-yt-bar::before {
      content: "";
      position: absolute;
      left: -16px;
      right: -16px;
      top: -6px;
      bottom: -12px;
      z-index: -1;
      pointer-events: none;
    }
    .sip-yt-stage[data-top=true] .sip-yt-bar {
      top: calc(100% + 5px);
      bottom: auto;
    }
    .sip-yt-stage[data-top=true] .sip-yt-bar::before {
      top: -12px;
      bottom: -6px;
    }
    .sip-yt-stage.settings-open .sip-yt-bar,
    .sip-yt-stage:not(:has(.sip-yt-box)) .sip-yt-bar {
      opacity: 0 !important;
      visibility: hidden !important;
      pointer-events: none !important;
    }
    #sip-ext-yt-overlay.sip-yt-stage:is(.bar-open, .dragging, :focus-within) .sip-yt-bar,
    #sip-ext-yt-overlay.sip-yt-stage .sip-yt-bar.pinned {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transition: opacity 0.14s ease, visibility 0s linear 0s;
    }
    #sip-ext-yt-overlay.sip-yt-stage:is(.bar-open, .dragging, :focus-within) .sip-yt-bar::before,
    #sip-ext-yt-overlay.sip-yt-stage .sip-yt-bar.pinned::before {
      pointer-events: auto;
    }

    /* 内嵌在微岛最左侧的 ⋮⋮ 拖动手柄 */
    .sip-yt-grip {
      position: relative;
      width: 20px;
      height: 24px;
      border: 0;
      border-radius: 999px;
      background: transparent;
      color: rgba(255, 255, 255, 0.58);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0;
      cursor: grab;
      touch-action: none;
      transition: background-color 0.12s ease, color 0.12s ease;
    }
    .sip-yt-grip:hover { background: rgba(255, 255, 255, 0.14); color: #fff; }
    .sip-yt-grip:active { cursor: grabbing; }

    /* 自定义轻提示（替代原生 title） */
    .sip-yt-bar [data-tip]::after {
      content: attr(data-tip) / "";
      position: absolute;
      bottom: calc(100% + 7px);
      left: 50%;
      transform: translateX(-50%);
      padding: 3px 7px;
      border-radius: 6px;
      background: rgba(16, 16, 20, 0.94);
      border: 1px solid rgba(255, 255, 255, 0.12);
      color: #f5f5f5;
      font: 500 10.5px/1.3 "Noto Sans SC", system-ui, sans-serif;
      white-space: nowrap;
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.12s ease;
      z-index: 80;
    }
    .sip-yt-stage[data-top=true] .sip-yt-bar [data-tip]::after {
      bottom: auto;
      top: calc(100% + 7px);
    }
    .sip-yt-bar [data-tip]:hover::after { opacity: 1; }

    /* 播放器控制栏「🐱 双语」品牌胶囊 */
    .sip-yt-entry {
      cursor: pointer;
      background: none;
      border: 0;
      color: white;
      vertical-align: top;
      padding: 0;
    }
    #movie_player .sip-yt-entry.ytp-button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      align-self: center;
      width: auto;
      min-width: 0;
      height: 100%;
      margin: 0 4px 0 0;
      padding: 0 2px;
      line-height: normal;
      text-align: center;
    }
    .sip-yt-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 24px;
      padding: 0 8px 0 5px;
      border-radius: 999px;
      background: rgba(20, 20, 24, 0.72);
      border: 1px solid rgba(255, 255, 255, 0.18);
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
      transition: background-color 0.14s ease, border-color 0.14s ease;
    }
    .sip-yt-pill svg {
      display: block;
      border-radius: 4px;
      flex-shrink: 0;
      transition: filter 0.14s ease, opacity 0.14s ease;
    }
    .sip-yt-pill-label {
      color: #ffffff;
      font: 600 11.5px/1 "Noto Sans SC", -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
      white-space: nowrap;
      text-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
    }
    .sip-yt-entry:focus-visible { outline: none; }
    .sip-yt-entry:focus-visible .sip-yt-pill {
      outline: 2px solid #fb923c;
      outline-offset: 2px;
    }
    .sip-yt-entry:hover .sip-yt-pill,
    .sip-yt-entry[aria-expanded=true] .sip-yt-pill {
      background: rgba(34, 34, 40, 0.9);
      border-color: rgba(233, 111, 26, 0.65);
    }
    .sip-yt-entry.off .sip-yt-pill svg {
      filter: grayscale(0.95);
      opacity: 0.62;
    }
    .sip-yt-entry.off .sip-yt-pill-label {
      color: rgba(255, 255, 255, 0.7);
    }
    .sip-yt-entry.floating {
      position: absolute;
      top: 12px;
      right: 14px;
      z-index: 62;
      padding: 0;
    }
    .ytp-autohide .sip-yt-entry.floating:not(:focus) { opacity: 0; }

    .sip-yt-settings {
      position: absolute;
      bottom: min(14%, 64px);
      right: 12px;
      width: min(326px, calc(100% - 24px));
      height: auto;
      max-height: calc(100% - min(14%, 64px) - 12px);
      display: flex;
      flex-direction: column;
      z-index: 110;
    }
    .ad-showing .sip-yt-stage, .ad-showing .sip-yt-entry { display: none !important; }
  `;
  (document.head ?? document.documentElement).appendChild(style);
}
