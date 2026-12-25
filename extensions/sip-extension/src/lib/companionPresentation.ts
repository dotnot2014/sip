/**
 * [INPUT]: 接收伴读面板显示的标题、原文和词汇。
 * [OUTPUT]: 提供学习助理的引文和追问布局。提供侧栏、抽屉和听写控件样式、文本显示和词汇发音。
 * [POS]: 伴读面板的呈现层。会话和来源判断留在伴读控制器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function kindBadge(kind: string): string {
  switch (kind) {
    case "article":
    case "rss":
      return "文章";
    case "book":
      return "电子书";
    case "episode":
    case "media":
      return "播客";
    case "highlight":
      return "划线";
    case "obsidian":
      return "笔记";
    case "youtube":
      return "YouTube";
    default:
      return "资料";
  }
}

export function speakWord(word: string): void {
  try {
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(word);
    u.lang = "en-US";
    u.rate = 0.94;
    synth.speak(u);
  } catch {
    // ignore
  }
}

export function findSentenceForWord(text: string, word: string): string {
  const clean = text.replace(/\s+/g, " ");
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`[^.!?。！？\\n]{0,120}\\b${escaped}\\b[^.!?。！？\\n]{0,120}[.!?]?`, "i").exec(
    clean,
  );
  return m ? m[0].trim() : word;
}

export const COMPANION_STYLES = `
  * { box-sizing: border-box; font-family: "LXGW WenKai", "Noto Serif SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
  .cb-shell {
    display: flex; flex-direction: column; height: 100%; width: 100%;
    background: #fffdf9; color: #241f1a; font-size: 13px; line-height: 1.5;
  }
  @media (prefers-color-scheme: dark) {
    .cb-shell { background: #1a1815; color: #f5f2ed; }
    .cb-head, .cb-tabs { background: rgba(255,255,255,0.03) !important; border-color: rgba(255,255,255,0.09) !important; }
    .cb-card { background: rgba(255,255,255,0.05) !important; border-color: rgba(255,255,255,0.09) !important; }
    .cb-btn-sec { background: rgba(255,255,255,0.08) !important; color: #f5f2ed !important; border-color: rgba(255,255,255,0.12) !important; }
    .cb-btn-sec:hover { background: rgba(255,255,255,0.14) !important; }
    .cb-input { background: rgba(255,255,255,0.06) !important; color: #f5f2ed !important; border-color: rgba(255,255,255,0.14) !important; }
    .cb-chip { background: rgba(255,255,255,0.07) !important; color: #dfd8cf !important; border-color: rgba(255,255,255,0.12) !important; }
    .cb-tab.active { background: rgba(233,111,26,0.22) !important; color: #ffab6e !important; }
    .cb-word-row { border-color: rgba(255,255,255,0.08) !important; }
    .cb-chat-user { background: rgba(233,111,26,0.2) !important; }
    .cb-chat-ai { background: rgba(255,255,255,0.06) !important; }
  }
  .cb-head {
    padding: 12px 14px 10px; background: #faf6f0;
    border-bottom: 1px solid rgba(36, 31, 26, 0.08);
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
  }
  .cb-brand { display: flex; align-items: center; gap: 7px; font-weight: 700; font-size: 14px; }
  .cb-dot { width: 8px; height: 8px; border-radius: 999px; background: #e96f1a; flex-shrink: 0; }
  .cb-icon-btn {
    border: none; background: transparent; color: inherit; opacity: 0.65; cursor: pointer;
    width: 26px; height: 26px; border-radius: 7px; display: inline-flex; align-items: center; justify-content: center;
    transition: background-color 0.12s ease, opacity 0.12s ease;
  }
  .cb-icon-btn:hover { opacity: 1; background: rgba(36, 31, 26, 0.07); }
  .cb-tabs {
    display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 2px;
    padding: 8px 12px; background: #fcfaf6; border-bottom: 1px solid rgba(36, 31, 26, 0.08);
  }
  .cb-tab {
    border: none; background: transparent; color: inherit; opacity: 0.68;
    border-radius: 8px; padding: 6px 4px; font-size: 12px; font-weight: 600; cursor: pointer;
    transition: background-color 0.12s ease, opacity 0.12s ease, color 0.12s ease;
  }
  .cb-study { display: grid; min-width: 0; grid-template-columns: minmax(0,1fr); gap: 10px; overflow-wrap: anywhere; }
  .cs-row { display:flex; align-items:center; flex-wrap:wrap; gap:6px 9px; }
  .cs-row > :first-child { margin-right:auto; }
  .cs-title { flex:1; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-weight:600; }
  .cs-link { color:#a5440a; cursor:pointer; background:transparent; font-size:12px; border:0; padding:4px 0; }
  .cs-link:hover { text-decoration:underline; }
  .cs-picker { position:relative; font-size:12px; border-radius:6px; background:rgba(146,116,82,.11); padding:3px 7px; }
  .cs-picker:focus-within { outline:2px solid #dc7634; }
  .cs-picker select { position:absolute; inset:0; opacity:0; width:100%; height:100%; cursor:pointer; }
  .cb-study .cs-quote .cs-row strong { margin-right:0; }
  .cs-quote .cs-picker { margin-right:auto; }
  .cb-study .cb-btn-pri { background:#b84c09; }
  .cb-study .cb-btn-pri:hover { background:#9c3c00; }
  .cb-study .cb-muted { opacity:.84; }
  @media (prefers-color-scheme:dark) {
    .cb-study .cb-foot-note { color:#90dfac; }
    .cb-study .cb-foot-note.err { color:#ffab86; }
  }
  .cs-quote blockquote { margin:4px 0; padding-left:10px; border-left:3px solid #dc7634; font-size:15px; line-height:1.7;
    white-space:pre-wrap; max-height:12em; overflow:auto; }
  .cs-quote summary { cursor:pointer; opacity:.8; font-size:12px; }
  .cs-quote p { margin:6px 0; white-space:pre-wrap; }
  .cs-question { border-top:1px solid rgba(125,117,109,.25); padding-top:9px; font-weight:600; }
  .cs-answer { white-space:pre-wrap; line-height:1.75; }
  .cs-conversation [role=status]:empty { display:none; }
  .cb-study .cb-foot-note { text-align:left; }
  @media (prefers-color-scheme: dark) { .cs-link { color:#ffb880; } }
  @media (max-width:285px) { .cb-tabs { padding:6px 4px; } .cb-tab { padding:6px 1px; } }
  .cb-tab:hover { opacity: 1; background: rgba(36, 31, 26, 0.05); }
  .cb-tab.active { opacity: 1; background: rgba(233, 111, 26, 0.14); color: #b54e0b; }
  .cb-body { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
  .cb-card {
    background: #f8f4ee; border: 1px solid rgba(36, 31, 26, 0.08);
    border-radius: 12px; padding: 11px 12px; display: flex; flex-direction: column; gap: 7px;
  }
  .cb-page-title { font-size: 13px; font-weight: 700; line-height: 1.4; }
  .cb-muted { font-size: 11.5px; opacity: 0.7; }
  .cb-badge {
    display: inline-block; padding: 1px 6px; border-radius: 5px; font-size: 10px; font-weight: 600;
    background: rgba(233, 111, 26, 0.14); color: #b54e0b; align-self: flex-start;
  }
  .cb-badge.neutral { background: rgba(36, 31, 26, 0.08); color: inherit; opacity: 0.85; }
  .cb-btn-pri, .cb-btn-sec {
    border-radius: 8px; padding: 6px 11px; font-size: 12px; font-weight: 600; cursor: pointer;
    border: 1px solid transparent; transition: opacity 0.12s ease, background-color 0.12s ease;
    display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  }
  .cb-btn-pri { background: #e96f1a; color: #fff; }
  .cb-btn-pri:hover { background: #d56213; }
  .cb-btn-pri:active { opacity: 0.82; }
  .cb-btn-pri:disabled { opacity: 0.55; cursor: default; }
  .cb-btn-sec { background: #fff; color: #2d2721; border-color: rgba(36, 31, 26, 0.12); }
  .cb-btn-sec:hover { background: #f2ece3; }
  .cb-btn-sec:disabled { opacity: 0.55; cursor: default; }
  .cb-list { margin: 0; padding-left: 17px; display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; }
  .cb-chips { display: flex; flex-wrap: wrap; gap: 5px; }
  .cb-chip {
    border: 1px solid rgba(36, 31, 26, 0.12); background: #fff; color: #4e463e;
    border-radius: 999px; font-size: 11px; font-weight: 500; padding: 3px 9px; cursor: pointer;
    transition: background-color 0.12s ease, border-color 0.12s ease;
  }
  .cb-chip:hover { background: #fff2e4; border-color: rgba(233, 111, 26, 0.4); }
  .cb-chip.active { background: rgba(233, 111, 26, 0.14); border-color: rgba(233, 111, 26, 0.48); color: #b54e0b; font-weight: 600; }
  .cb-chat { display: flex; flex-direction: column; gap: 7px; }
  .cb-chat-user {
    align-self: flex-end; max-width: 90%; padding: 7px 10px; border-radius: 10px;
    background: rgba(233, 111, 26, 0.13); font-size: 12.5px;
  }
  .cb-chat-ai {
    padding: 8px 10px; border-radius: 10px; background: #f5f0e8;
    font-size: 12.5px; white-space: pre-wrap; display: flex; flex-direction: column; gap: 6px;
  }
  .cb-ask-row { display: flex; gap: 6px; }
  .cb-ask-row .cb-input { min-width: 0; }
  .cb-ask-row button { flex: none; }
  .cb-ask-row [hidden], .cb-voice-note [hidden] { display: none; }
  .cb-mic { align-self: center; width: 30px; height: 30px; padding: 0; opacity: .85; }
  .cb-mic:hover { background: rgba(233,111,26,.14); }
  .cb-voice-note { font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
  .cb-voice-note time {
    font-size: 11px; font-variant-numeric: tabular-nums; font-weight: 600; margin-right: 7px;
  }
  .cb-voice-note time::before {
    content: ""; display: inline-block; width: 7px; height: 7px; border-radius: 50%;
    margin-right: 5px; vertical-align: 1px; background: #e96f1a;
  }
  .cb-input {
    flex: 1; border-radius: 8px; border: 1px solid rgba(36, 31, 26, 0.14);
    background: #fff; color: inherit; padding: 7px 9px; font-size: 12px; outline: none;
  }
  .cb-input:focus { border-color: rgba(233, 111, 26, 0.55); }
  .cb-stats-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
  .cb-stat {
    background: rgba(255,255,255,0.65); border: 1px solid rgba(36, 31, 26, 0.07);
    border-radius: 9px; padding: 8px 6px; text-align: center;
  }
  @media (prefers-color-scheme: dark) {
    .cb-stat { background: rgba(255,255,255,0.05); border-color: rgba(255,255,255,0.08); }
  }
  .cb-stat-val { font-size: 17px; font-weight: 700; color: #e96f1a; }
  .cb-stat-lbl { font-size: 10px; opacity: 0.68; }
  .cb-word-row {
    display: flex; align-items: flex-start; justify-content: space-between; gap: 8px;
    padding: 8px 0; border-bottom: 1px solid rgba(36, 31, 26, 0.07);
  }
  .cb-word-row:last-child { border-bottom: none; }
  .cb-flashcard {
    background: #f8f4ee; border: 1px solid rgba(36, 31, 26, 0.12);
    border-radius: 14px; padding: 20px 16px; display: flex; flex-direction: column;
    align-items: center; text-align: center; gap: 10px; cursor: pointer; min-height: 185px;
    justify-content: center;
  }
  .cb-fc-word { font-size: 22px; font-weight: 700; }
  .cb-spinner {
    display: inline-block; width: 12px; height: 12px; border-radius: 999px;
    border: 2px solid rgba(233, 111, 26, 0.25); border-top-color: #e96f1a;
    animation: cb-spin 0.7s linear infinite;
  }
  @keyframes cb-spin { to { transform: rotate(360deg); } }
  .cb-foot-note { font-size: 11px; color: #15803d; font-weight: 600; text-align: center; }
  .cb-foot-note.err { color: #c2410c; }
  .cb-progress { height: 5px; border-radius: 999px; background: rgba(36,31,26,0.08); overflow: hidden; }
  .cb-progress-bar { height: 100%; background: #e96f1a; transition: width 0.2s ease; }
`;
