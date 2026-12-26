/**
 * [INPUT]: mockRuntime.ts 与真实 src/lib UI 模块（SelectionPopover / FloatingPill / CompanionBrainUI / BilingualPageController）。
 * [OUTPUT]: 四面板可切换、可调视口、可切桥接状态与主题的 Vite HMR 热更新工作台。
 * [POS]: 改样式/排版/交互状态机时保存即更新（~50ms），零扩展打包与重载成本。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  getMockBridgeMode,
  installMockChromeRuntime,
  setMockBridgeMode,
  WORKBENCH_SAMPLE,
  type MockBridgeMode,
} from "./mockRuntime.ts";
import { BilingualPageController } from "../src/lib/bilingualPage.ts";
import { COMPANION_STYLES, mountCompanionBrainUI } from "../src/lib/companionBrainUI.ts";
import { FloatingPill } from "../src/lib/floatingPill.ts";
import { SelectionEngineChoice } from "../src/lib/selectionEngineChoice.ts";
import { SelectionPopover } from "../src/lib/selectionPopover.ts";
import { DEFAULT_EXT_SETTINGS, type ExtSettings, type TranslateEngine } from "../src/lib/types.ts";

installMockChromeRuntime();

type PanelId = "reading" | "sidepanel" | "popup" | "options";

let activePanel: PanelId = "reading";
let viewportWidth = "100%";
let dark = false;
let settings: ExtSettings = {
  ...DEFAULT_EXT_SETTINGS,
  enabled: true,
  showFloatingPill: true,
  webHighlightsEnabled: true,
  selectionActionMode: "instant",
};

const style = document.createElement("style");
style.textContent = `
  :root {
    --wb-bg: #f6f3ee;
    --wb-surface: #fffdf9;
    --wb-border: rgba(50, 42, 32, 0.12);
    --wb-text: #221e1a;
    --wb-muted: #6f675d;
    --wb-accent: #d96b27;
    --wb-accent-soft: rgba(217, 107, 39, 0.12);
    --wb-hover: rgba(50, 42, 32, 0.06);
  }
  html[data-wb-theme="dark"] {
    --wb-bg: #161513;
    --wb-surface: #1f1d1a;
    --wb-border: rgba(240, 232, 220, 0.12);
    --wb-text: #efeae2;
    --wb-muted: #a69e92;
    --wb-accent: #ef8a48;
    --wb-accent-soft: rgba(239, 138, 72, 0.18);
    --wb-hover: rgba(240, 232, 220, 0.08);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--wb-bg);
    color: var(--wb-text);
    font-family: "LXGW WenKai", "Noto Sans SC", system-ui, -apple-system, sans-serif;
    min-height: 100vh;
  }
  .wb-shell { display: flex; flex-direction: column; min-height: 100vh; }
  .wb-bar {
    position: sticky; top: 0; z-index: 50;
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 10px;
    padding: 10px 18px;
    background: var(--wb-surface);
    border-bottom: 1px solid var(--wb-border);
  }
  .wb-brand { display: flex; align-items: center; gap: 10px; font-weight: 600; font-size: 14px; }
  .wb-pill {
    padding: 2px 8px; border-radius: 999px; font-size: 11px;
    background: var(--wb-accent-soft); color: var(--wb-accent);
  }
  .wb-group { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .wb-btn {
    cursor: pointer;
    border: 1px solid var(--wb-border);
    background: transparent;
    color: var(--wb-text);
    padding: 5px 11px;
    border-radius: 8px;
    font: 12.5px/1.2 "Noto Sans SC", system-ui, sans-serif;
    transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, opacity 90ms ease;
  }
  .wb-btn:hover { background: var(--wb-hover); }
  .wb-btn:active { opacity: 0.72; }
  .wb-btn[aria-pressed="true"] {
    background: var(--wb-accent-soft);
    border-color: var(--wb-accent);
    color: var(--wb-accent);
    font-weight: 600;
  }
  .wb-select {
    cursor: pointer;
    border: 1px solid var(--wb-border);
    background: var(--wb-surface);
    color: var(--wb-text);
    padding: 5px 8px;
    border-radius: 8px;
    font: 12.5px/1.2 "Noto Sans SC", system-ui, sans-serif;
  }
  .wb-stage {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 20px 16px 40px;
  }
  .wb-frame {
    width: 100%;
    max-width: 100%;
    background: var(--wb-surface);
    border: 1px solid var(--wb-border);
    border-radius: 14px;
    overflow: hidden;
    min-height: calc(100vh - 110px);
    display: flex;
    flex-direction: column;
  }
  .wb-actions {
    display: flex; flex-wrap: wrap; gap: 8px;
    padding: 10px 16px;
    border-bottom: 1px solid var(--wb-border);
    background: var(--wb-bg);
  }
  .wb-article {
    padding: 28px 34px 96px;
    max-width: 780px;
    margin: 0 auto;
    font-size: 17px;
    line-height: 1.75;
  }
  .wb-article h1 { font-size: 26px; margin: 0 0 10px; line-height: 1.3; }
  .wb-article .meta { color: var(--wb-muted); font-size: 13px; margin-bottom: 22px; }
  .wb-article p { margin: 18px 0; }
  .wb-iframe {
    border: 0;
    width: 100%;
    height: calc(100vh - 120px);
    background: var(--wb-surface);
  }
  .wb-sidepanel-wrap {
    height: calc(100vh - 165px);
    overflow: hidden;
  }
  ${COMPANION_STYLES}
`;
document.head.appendChild(style);

const root = document.getElementById("wb-root")!;
let pill: FloatingPill | null = null;
let popover: SelectionPopover | null = null;
let bilingual: BilingualPageController | null = null;
let companionCtrl: ReturnType<typeof mountCompanionBrainUI> | null = null;

function disposeCurrent(): void {
  pill?.unmount?.();
  pill = null;
  popover?.hide?.();
  popover = null;
  bilingual = null;
  companionCtrl = null;
}

function render(): void {
  disposeCurrent();
  document.documentElement.dataset.wbTheme = dark ? "dark" : "light";
  const bridgeMode = getMockBridgeMode();

  root.innerHTML = `
    <div class="wb-shell">
      <header class="wb-bar">
        <div class="wb-brand">
          <span>Sip Extension Workbench</span>
          <span class="wb-pill">Vite HMR</span>
        </div>
        <div class="wb-group" role="tablist" aria-label="调试面板">
          ${(["reading", "sidepanel", "popup", "options"] as PanelId[])
            .map((id) => {
              const labels: Record<PanelId, string> = {
                reading: "正文与选区卡",
                sidepanel: "伴读侧栏",
                popup: "弹窗",
                options: "设置页",
              };
              return `<button class="wb-btn" data-panel="${id}" aria-pressed="${activePanel === id}">${labels[id]}</button>`;
            })
            .join("")}
        </div>
        <div class="wb-group">
          <select class="wb-select" id="wb-bridge" aria-label="模拟桥接状态">
            <option value="connected" ${bridgeMode === "connected" ? "selected" : ""}>桥接: 已连接</option>
            <option value="disconnected" ${bridgeMode === "disconnected" ? "selected" : ""}>桥接: 未连接</option>
            <option value="slow" ${bridgeMode === "slow" ? "selected" : ""}>桥接: 慢网 650ms</option>
            <option value="error" ${bridgeMode === "error" ? "selected" : ""}>桥接: 接口报错</option>
          </select>
          <select class="wb-select" id="wb-width" aria-label="视口宽度">
            <option value="100%" ${viewportWidth === "100%" ? "selected" : ""}>宽: 100%</option>
            <option value="520px" ${viewportWidth === "520px" ? "selected" : ""}>宽: 520px</option>
            <option value="390px" ${viewportWidth === "390px" ? "selected" : ""}>宽: 390px</option>
            <option value="320px" ${viewportWidth === "320px" ? "selected" : ""}>宽: 320px</option>
          </select>
          <button class="wb-btn" id="wb-theme" aria-pressed="${dark}">${dark ? "浅色" : "深色"}</button>
        </div>
      </header>
      <main class="wb-stage">
        <div class="wb-frame" style="width:${viewportWidth};" id="wb-frame"></div>
      </main>
    </div>
  `;

  root.querySelectorAll<HTMLButtonElement>("[data-panel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activePanel = btn.dataset.panel as PanelId;
      render();
    });
  });
  root.querySelector<HTMLSelectElement>("#wb-bridge")?.addEventListener("change", (ev) => {
    setMockBridgeMode((ev.target as HTMLSelectElement).value as MockBridgeMode);
  });
  root.querySelector<HTMLSelectElement>("#wb-width")?.addEventListener("change", (ev) => {
    viewportWidth = (ev.target as HTMLSelectElement).value;
    const frame = root.querySelector<HTMLElement>("#wb-frame");
    if (frame) frame.style.width = viewportWidth;
  });
  root.querySelector<HTMLButtonElement>("#wb-theme")?.addEventListener("click", () => {
    dark = !dark;
    render();
  });

  const frame = root.querySelector<HTMLElement>("#wb-frame")!;
  if (activePanel === "reading") mountReading(frame);
  else if (activePanel === "sidepanel") mountSidepanel(frame);
  else if (activePanel === "popup") mountIframe(frame, "/workbench/popup.html", "368px");
  else mountIframe(frame, "/workbench/options.html", "100%");
}

function mountReading(frame: HTMLElement): void {
  frame.innerHTML = `
    <div class="wb-actions">
      <button class="wb-btn" id="wb-open-tr">打开选区译文卡</button>
      <button class="wb-btn" id="wb-open-word">打开单词释义卡</button>
      <button class="wb-btn" id="wb-toggle-bi">切换双语对照</button>
      <button class="wb-btn" id="wb-toggle-pill">显隐悬浮球</button>
    </div>
    <article class="wb-article" id="wb-article">
      <h1>${WORKBENCH_SAMPLE.title}</h1>
      <div class="meta">直接选中正文任意句子或点击上方预设按钮，改源码保存后 ~50ms 热更新。</div>
      <p id="wb-p1">
        The first source introduction discusses early drafts:
        <span id="wb-q1">A clear record makes the change easier to follow</span> when revising the early report.
      </p>
      <p id="wb-p2">
        Tight feedback cycles turn browser extension development from a slow build-reload ritual into immediate creative iteration.
      </p>
      <p id="wb-p3">
        Modern reading workflows rely on crisp typography, predictable keyboard navigation, and zero unexpected focus jumps.
      </p>
    </article>
  `;

  bilingual = new BilingualPageController();
  const engineChoice = new SelectionEngineChoice(
    () => settings,
    async (engine: TranslateEngine | null) => {
      settings = { ...settings, selectionTranslateEngine: engine };
    },
  );
  popover = new SelectionPopover(engineChoice);
  pill = new FloatingPill({
    getState: () => ({
      active: bilingual?.isActive?.() ?? false,
      displayMode: "bilingual",
      highlights: [],
    }),
    onSetMode: (mode) => {
      if (mode === "off") bilingual?.disable?.();
      else bilingual?.enable?.(mode);
    },
    onOpenCompanion: () => {
      activePanel = "sidepanel";
      render();
    },
    onClipPage: async () => ({ ok: true }),
    onHide: async () => {
      pill?.unmount?.();
    },
    onTopChange: () => {},
  });
  pill.mount(44);

  const openPreset = (text: string) => {
    const el = frame.querySelector("#wb-q1") || frame.querySelector("#wb-p1");
    const r = el?.getBoundingClientRect();
    const rect = r ? DOMRect.fromRect(r) : new DOMRect(160, 220, 160, 25);
    void popover?.open({
      text,
      sentence: WORKBENCH_SAMPLE.text,
      rect,
      sourceKind: "web",
      sourceUrl: WORKBENCH_SAMPLE.url,
      sourceTitle: WORKBENCH_SAMPLE.title,
    });
  };

  frame.querySelector("#wb-open-tr")?.addEventListener("click", () => {
    openPreset("A clear record makes the change easier to follow");
  });
  frame.querySelector("#wb-open-word")?.addEventListener("click", () => {
    openPreset("iteration");
  });
  frame.querySelector("#wb-toggle-bi")?.addEventListener("click", () => {
    if (bilingual?.isActive?.()) bilingual.disable();
    else bilingual?.enable?.("bilingual");
  });
  frame.querySelector("#wb-toggle-pill")?.addEventListener("click", () => {
    if (document.getElementById("sip-ext-floating-pill-host")) pill?.unmount?.();
    else pill?.mount(44);
  });
}

function mountSidepanel(frame: HTMLElement): void {
  frame.innerHTML = `
    <div class="wb-actions">
      <button class="wb-btn" id="wb-quote">注入选区追问</button>
      <button class="wb-btn" id="wb-hl">注入划线笔记</button>
      <button class="wb-btn" id="wb-study">切到学习助理</button>
    </div>
    <div class="wb-sidepanel-wrap" id="wb-sidepanel-host"></div>
  `;
  const host = frame.querySelector<HTMLElement>("#wb-sidepanel-host")!;
  companionCtrl = mountCompanionBrainUI({
    root: host,
    getPageContext: async () => ({
      url: WORKBENCH_SAMPLE.url,
      title: WORKBENCH_SAMPLE.title,
      text: WORKBENCH_SAMPLE.text,
    }),
    studyPage: {
      locate: async () => true,
      selection: async () => "A clear record makes the change easier to follow",
    },
  });
  frame.querySelector("#wb-quote")?.addEventListener("click", () => {
    companionCtrl?.quoteSelection(
      "Tight feedback cycles turn browser extension development from a slow build-reload ritual into immediate creative iteration.",
      WORKBENCH_SAMPLE.url,
      { translation: "紧凑的反馈循环把扩展开发从缓慢的打包重载变成即时创作。", engineLabel: "微软" },
    );
  });
  frame.querySelector("#wb-hl")?.addEventListener("click", () => {
    companionCtrl?.captureHighlight({
      quoteOrig: "A clear record makes the change easier to follow",
      quoteZh: "清晰的记录让变化更易于追踪。",
      sourceUrl: WORKBENCH_SAMPLE.url,
      sourceTitle: WORKBENCH_SAMPLE.title,
    });
  });
  frame.querySelector("#wb-study")?.addEventListener("click", () => {
    host.querySelector<HTMLButtonElement>("[data-tab='study']")?.click();
  });
}

function mountIframe(frame: HTMLElement, src: string, defaultWidth: string): void {
  if (viewportWidth === "100%" && defaultWidth !== "100%") {
    frame.style.width = defaultWidth;
  }
  frame.innerHTML = `<iframe class="wb-iframe" src="${src}" title="${src}"></iframe>`;
}

render();
