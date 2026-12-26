/**
 * [INPUT]: companionReading 在容器写入字体、字号、行高与段距。companionPresentation 提供主题色。
 * [OUTPUT]: READING_CONTROLS_CSS 统一排版控件。READING_BODY_CSS 约束 Markdown 和对话的视觉层级。
 * [POS]: 伴读侧栏和抽屉共用正文样式。完整设置页只引入控件样式。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export const READING_CONTROLS_CSS = `
  .cr-options {
    --cb-ink:var(--ink); --cb-ink-2:var(--ink-2); --cb-muted:var(--muted);
    --cb-paper:var(--card); --cb-soft:var(--group); --cb-border:var(--line);
    --cb-hover:var(--hover); --cb-pub:var(--accent);
  }
  .cr-panel.cb-popover { max-width:328px; max-height:100%; }
  .cr-head { flex:none; border-bottom:1px solid var(--cb-border); padding:8px 12px 8px 15px; font-size:14px; }
  .cr-content { padding:12px 14px; gap:12px; overflow:auto; overscroll-behavior:contain; }
  .cr-content > * { flex:none; }
  .cr-content .cb-muted { font-size:12px; color:var(--cb-ink-2); }
  .cr-content #cbGlobalPrompt { width:100%; line-height:1.6; min-height:54px; }
  .cr-controls { width:100%; display:grid; gap:11px; color:var(--cb-ink-2); font-size:12px; font-weight:500; }
  .cr-controls button { background:transparent; border:0; color:inherit; padding:0; cursor:pointer; font:inherit; }
  .cr-controls button:focus-visible, .cr-controls input:focus-visible { outline:2px solid var(--cb-pub); outline-offset:1px; }
  .cr-sample { text-align:center; border-radius:10px; background:var(--cb-soft); padding:12px 5px; color:var(--cb-ink);
    font:400 var(--cb-chat-size)/var(--cb-leading) var(--cb-chat-font); overflow-wrap:anywhere; text-wrap:balance; }
  .cr-sample p { margin:0; }
  .cr-sample p + p { margin-top:var(--cb-spacing); }
  .cr-row { display:grid; grid-template-columns:minmax(36px,1fr) minmax(0,5fr); gap:8px; align-items:center; }
  .cr-group { display:grid; grid-template-columns:repeat(3,1fr); background:var(--cb-soft); padding:3px; border-radius:9px; }
  .cr-group button { height:27px; border-radius:6px; font-size:12px; }
  .cr-group [data-font] { font-size:14px; }
  .cr-group button:hover,.cr-size button:hover { background:var(--cb-hover); }
  .cr-group button[aria-pressed=true] { color:var(--cb-ink); background:var(--cb-paper); font-weight:600;
    box-shadow:0 1px 3px rgba(0,0,0,.1),0 0 0 1px var(--cb-border); }
  .cr-size { display:grid; grid-template-columns:24px minmax(0,1fr) 24px 44px; align-items:center; gap:4px; }
  .cr-size input { width:100%; min-width:0; margin:0; height:26px; accent-color:var(--cb-pub); cursor:pointer; }
  .cr-size output { font-size:12px; text-align:right; font-variant-numeric:tabular-nums; }
  .cr-size button { height:26px; border-radius:6px; font-size:12px; font-weight:600; }
  .cr-size button[data-step="0.5"] { font-size:17px; }
  .cr-size button:disabled { opacity:.35; cursor:default; }
  .cr-end { display:flex; justify-content:space-between; font-size:11.5px; color:var(--cb-muted); }
  .cr-end button:hover { color:var(--cb-ink); text-decoration:underline; }
  .cr-options .cr-controls { max-width:550px; margin:auto; gap:15px; }
  .cr-options .cr-row { grid-template-columns:1fr minmax(0,3fr); font-size:13px; }
`;

export const READING_BODY_CSS = `
  .cb-body { padding-inline:clamp(12px,4.4vw,24px); }
  .cb-chat { width:100%; max-width:46rem; margin-inline:auto; min-width:0; flex:none; gap:14px; }
  .cb-chat-ai,.cb-chat-user,.cb-turn-quote,.cb-chat-tr-text,.cb-md {
    font-family:var(--cb-chat-font); font-size:var(--cb-chat-size); line-height:var(--cb-leading);
    min-width:0; overflow-wrap:anywhere; line-break:strict; font-kerning:normal; text-spacing-trim:trim-start;
  }
  .cb-turn-quote { font-size:calc(.93 * var(--cb-chat-size)); }
  .cb-chat-ai { gap:0; }
  .cb-chat-ai > :not(:empty) + :not(:empty) { margin-top:.55em; }
  .cb-chat-ai > .cb-row { margin-top:.8em; }
  .cb-chat-ai > [data-stream-trace]:not(:empty) { margin-top: 2px; }
  .cb-chat-ai > [data-stream-status]:empty,.cb-chat-ai > [data-stream-think]:empty,.cb-chat-ai > [data-stream-trace]:empty { display:none; }
  .cb-chat-ai > .cb-md:first-child { margin:0; }
  .cb-chat-ai .cb-think-body { font-size:.92em; line-height:var(--cb-leading); color:var(--cb-ink-2); }
  .cb-md { color:var(--cb-ink); }
  :is(.cb-md,.cb-think-body) :is(p,ul,ol,blockquote,hr,h1,h2,h3,h4,h5,h6,pre) { margin:0; }
  :is(.cb-md,.cb-think-body, .cb-md blockquote, .cb-md li) > * + * { margin-block-start:var(--cb-spacing); }
  :is(.cb-md,.cb-think-body) :is(h1,h2,h3,h4,h5,h6) {
    color:var(--cb-ink); font-weight:700; font-size:1em; line-height:1.42; text-wrap:balance; letter-spacing:-.01em;
  }
  :is(.cb-md,.cb-think-body) h1 { font-size:1.42em; }
  :is(.cb-md,.cb-think-body) h2 { font-size:1.25em; }
  :is(.cb-md,.cb-think-body) h3 { font-size:1.12em; }
  :is(.cb-md,.cb-think-body) * + :is(h1,h2,h3,h4,h5,h6) { margin-top:calc(.65em + var(--cb-spacing)); }
  :is(.cb-md,.cb-think-body) :is(h1,h2,h3,h4,h5,h6) + * { margin-top:calc(.58 * var(--cb-spacing)); }
  :is(.cb-md,.cb-think-body) :is(ul,ol) { padding-inline-start:1.48em; }
  .cb-md ol[start] { padding-inline-start:2em; }
  .cb-md li { padding-inline-start:.17em; }
  .cb-md li::marker { color:var(--cb-ink-2); font-size:.93em; font-variant-numeric:tabular-nums; font-weight:600; }
  .cb-md li + li,.cb-md li > :is(ul,ol) { margin-top:calc(.48 * var(--cb-spacing)); }
  .cb-md p + :is(ul,ol) { margin-top:calc(.6 * var(--cb-spacing)); }
  .cb-md strong { font-weight:700; color:var(--cb-ink); }
  .cb-md del { color:var(--cb-muted); }
  :is(.cb-md,.cb-think-body) code,.cb-md-codehead { font-family:ui-monospace, "SFMono-Regular", Consolas, Menlo, monospace; }
  :is(.cb-md,.cb-think-body) code { font-size:.89em; background:var(--cb-card); padding:.1em .3em; border-radius:4px;
    -webkit-box-decoration-break:clone; box-decoration-break:clone; }
  .cb-md-codewrap, .cb-md-table-wrap { max-width:100%; border:1px solid var(--cb-border-strong); border-radius:10px; overflow:hidden; }
  .cb-md-codewrap { background:var(--cb-list); }
  .cb-md-codehead { display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid var(--cb-border);
    padding:5px 9px 5px 12px; font-size:12px; line-height:1.5; color:var(--cb-ink-2); gap:8px; }
  .cb-md-codehead span { margin-right:auto; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .cb-md-copy { font:500 12px/1.6 system-ui,sans-serif; color:var(--cb-ink-2); flex:none; padding:2px 6px; border-radius:5px; }
  .cb-md-copy[aria-pressed=true] { color:var(--cb-ink); background:var(--cb-border); }
  .cb-md-copy:hover { background:var(--cb-hover); }
  .cb-md-codewrap pre { padding:.86em 1em; overflow:auto; font-size:.89em; line-height:1.62; tab-size:2; white-space:pre; }
  .cb-md-codehead:has([aria-pressed=true]) + pre { white-space:pre-wrap; overflow-wrap:anywhere; }
  .cb-md-codewrap :is(.hljs-keyword,.hljs-built_in,.hljs-literal) { color:#8041a7; }
  .cb-md-codewrap :is(.hljs-title,.hljs-number,.hljs-attr) { color:#215cad; }
  .cb-md-codewrap :is(.hljs-string,.hljs-regexp) { color:#086845; }
  .cb-md-codewrap .hljs-comment { color:var(--cb-muted); }
  @media (prefers-color-scheme:dark) {
    .cb-md-codewrap :is(.hljs-keyword,.hljs-built_in,.hljs-literal) { color:#d4a3ff; }
    .cb-md-codewrap :is(.hljs-title,.hljs-number,.hljs-attr) { color:#94c9ff; }
    .cb-md-codewrap :is(.hljs-string,.hljs-regexp) { color:#8edcb6; }
  }
  .cb-md-codewrap pre code { font-size:inherit; background:none; padding:0; }
  :is(.cb-md,.cb-think-body) blockquote { padding:.68em .9em; background:var(--cb-list); color:var(--cb-ink-2); border-radius:9px; }
  .cb-md hr { border:0; border-top:1px solid var(--cb-border-strong); }
  :is(.cb-md,.cb-think-body) a { color:color-mix(in srgb, var(--cb-pub) 78%, var(--cb-ink)); text-underline-offset:.2em; text-decoration-thickness:1px; }
  .cb-md a:hover { text-decoration-thickness:2px; }
  .cb-md-table-wrap { overflow-x:auto; overscroll-behavior-inline:contain; }
  .cb-md-table-wrap table { width:100%; border-collapse:collapse; font-size:.92em; line-height:var(--cb-leading); font-variant-numeric:tabular-nums; }
  .cb-md-table-wrap :is(th,td) { padding:.5em .7em; min-width:5.5em; text-align:start; vertical-align:top; border-bottom:1px solid var(--cb-border); }
  .cb-md-table-wrap th { font-weight:600; background:var(--cb-list); }
  .cb-md-table-wrap tr:last-child td { border:0; }
  .cb-md-table-wrap tbody tr:hover { background:var(--cb-hover); }
  .cb-md-codewrap pre,.cb-md-table-wrap { scrollbar-width:thin; scrollbar-color:var(--cb-border-strong) transparent; }
  .cb-md ::selection { background:color-mix(in srgb, var(--cb-pub) 23%, transparent); }
`;
