/**
 * [INPUT]: 字幕控制器创建的播放器容器、字幕浮层和学习控件。
 * [OUTPUT]: 提供浮层标识、字幕显隐类和各平台共用样式。
 * [POS]: 集中维护字幕外观和控件显隐。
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
      gap: 5px;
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
      font-family: "LXGW WenKai", "Noto Serif SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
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
    .sip-yt-bar {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: nowrap;
      white-space: nowrap;
      justify-content: center;
      opacity: 0;
      transition: opacity 0.16s ease;
    }
    #${YT_OVERLAY_ID}:hover .sip-yt-bar,
    .sip-yt-bar.pinned { opacity: 1; }
    .sip-yt-btn {
      border: 1px solid rgba(255, 255, 255, 0.2);
      background: rgba(20, 18, 16, 0.86);
      color: #f5f2ed;
      border-radius: 999px;
      font-size: 11px;
      padding: 2px 9px;
      cursor: pointer;
      transition: background-color 0.12s ease, border-color 0.12s ease;
    }
    .sip-yt-btn:hover { background: rgba(48, 42, 36, 0.94); }
    .sip-yt-btn.active { background: #e96f1a; border-color: #e96f1a; color: #fff; }
    .sip-yt-cloze {
      display: inline-block; width: 88px; margin: 0 2px; padding: 0 5px;
      border: 1px solid rgba(255, 255, 255, 0.45); border-radius: 5px;
      background: rgba(255, 255, 255, 0.14); color: #fff; font-size: 0.92em;
      text-align: center; outline: none;
    }
    .sip-yt-cloze.ok { border-color: #4ade80; background: rgba(74, 222, 128, 0.25); color: #bbf7d0; }
    .sip-yt-cloze.err { border-color: #f87171; background: rgba(248, 113, 113, 0.24); }
  `;
  (document.head ?? document.documentElement).appendChild(style);
}
