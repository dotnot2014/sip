/**
 * [INPUT]: 内容脚本提供网页上下文，窗口地址随页内导航变化。
 * [OUTPUT]: 支持拖动调宽和双击换边。封闭影子树隔离听写和草稿。重开时恢复原来源会话。助理从当前页取选文并定位已存划线。
 * [POS]: Safari 等无原生侧栏的浏览器使用此抽屉。只在打开期间观察当前地址。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { COMPANION_STYLES, mountCompanionBrainUI, type CompanionTab } from "./companionBrainUI.ts";
import type { StudyPage } from "./companionStudy.ts";
import { companionSourceKey, createCompanionSessions } from "./companionSessions.ts";
import type { CapturedHighlightPayload, PageContext } from "./types.ts";

export function drawerWidth(width: number, viewport: number) {
  return Math.round(Math.min(viewport * 0.94, Math.max(320, Math.min(720, width))));
}

const DRAWER_HOST_ID = "sip-ext-companion-drawer-host";

export class CompanionDrawer {
  private width = 388;
  private left = false;
  private host: HTMLDivElement | null = null;
  private readonly sessions = createCompanionSessions();
  private controller: ReturnType<typeof mountCompanionBrainUI> | null = null;
  private routeTimer: number | null = null;
  private getPageContext: () => Promise<PageContext | null>;
  private onVocabChanged?: () => void;
  private onHighlightRemoved?: (id: string, url: string) => void;

  private readonly studyPage?: StudyPage;

  constructor(
    getPageContext: () => Promise<PageContext | null>,
    onVocabChanged?: () => void,
    studyPage?: StudyPage,
    onHighlightRemoved?: (id: string, url: string) => void,
  ) {
    this.studyPage = studyPage;
    this.getPageContext = getPageContext;
    this.onVocabChanged = onVocabChanged;
    this.onHighlightRemoved = onHighlightRemoved;
  }

  isOpen(): boolean {
    return Boolean(this.host?.isConnected);
  }

  toggle(): boolean {
    if (this.isOpen()) {
      this.close();
      return false;
    }
    this.open();
    return true;
  }

  captureHighlight(hl: CapturedHighlightPayload): void {
    if (this.isOpen()) {
      this.controller?.captureHighlight(hl);
    }
  }

  removeHighlight(id: string): void {
    if (this.isOpen()) {
      this.controller?.removeHighlight(id);
    }
  }

  openTab(tab: CompanionTab): void {
    if (!this.isOpen()) {
      this.open();
    }
    this.controller?.selectTab(tab);
  }

  openWithQuote(
    quote: string,
    sourceUrl?: string,
    handoff?: { translation?: string; engineLabel?: string; question?: string },
  ): void {
    if (!this.isOpen()) {
      this.open();
    }
    if (quote.trim()) {
      this.controller?.quoteSelection(quote, sourceUrl, handoff);
    }
  }

  // -- 控件独立于问答内容。流式重绘不会打断拖动。 --
  private attachGrip(host: HTMLDivElement, shadow: ShadowRoot): void {
    const grip = document.createElement("div");
    grip.tabIndex = 0;
    grip.setAttribute("role", "separator");
    grip.setAttribute("aria-orientation", "vertical");
    grip.setAttribute("aria-label", "伴读栏宽度，左右键调整，回车换边");
    grip.title = "拖动调宽 · 双击换边";
    grip.style.cssText = "position:absolute;top:0;bottom:0;width:10px;cursor:ew-resize;touch-action:none;z-index:2;";
    const bar = document.createElement("div");
    bar.style.cssText = "position:absolute;top:calc(50% - 18px);left:3px;width:4px;height:36px;border-radius:3px;background:rgba(128,128,128,.5);";
    grip.append(bar);
    const viewport = () => window.innerWidth || document.documentElement.clientWidth || this.width / 0.94;
    const layout = () => {
      host.style.left = this.left ? "0" : "auto";
      host.style.right = this.left ? "auto" : "0";
      host.style.width = this.width + "px";
      grip.style.left = this.left ? "auto" : "-5px";
      grip.style.right = this.left ? "-5px" : "auto";
      grip.setAttribute("aria-valuemin", String(drawerWidth(320, viewport())));
      grip.setAttribute("aria-valuemax", String(drawerWidth(720, viewport())));
      grip.setAttribute("aria-valuenow", String(drawerWidth(this.width, viewport())));
    };
    const swap = () => { this.left = !this.left; layout(); };
    grip.addEventListener("dblclick", swap);
    grip.addEventListener("keydown", e => {
      if (e.key === "Enter") swap();
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const delta = (e.key === "ArrowRight") === this.left ? 24 : -24;
        this.width = drawerWidth(host.clientWidth + delta, viewport());
        layout();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    });
    grip.addEventListener("pointerdown", e => {
      if (!e.isPrimary || e.button !== 0) return;
      grip.setPointerCapture(e.pointerId);
    });
    grip.addEventListener("pointermove", e => {
      if (!grip.hasPointerCapture(e.pointerId)) return;
      this.width = drawerWidth(this.left ? e.clientX : viewport() - e.clientX, viewport());
      layout();
    });
    grip.addEventListener("focus", layout);
    shadow.append(grip);
    layout();
  }

  open(): void {
    if (this.host?.isConnected) return;
    const host = document.createElement("div");
    host.id = DRAWER_HOST_ID;
    host.className = "sip-ext-root";
    host.style.cssText =
      "position:fixed;top:0;bottom:0;max-width:94vw;z-index:2147483645;box-shadow:-1px 0 0 rgba(36,31,26,0.12),-14px 0 40px rgba(20,15,10,0.18);";
    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `:host { all: initial; } ${COMPANION_STYLES}`;
    const mount = document.createElement("div");
    mount.style.cssText = "height:100vh;width:100%;";
    shadow.appendChild(style);
    shadow.appendChild(mount);
    this.attachGrip(host, shadow);
    document.documentElement.appendChild(host);
    this.host = host;

    this.controller = mountCompanionBrainUI({
      root: mount,
      getPageContext: this.getPageContext,
      sessions: this.sessions,
      studyPage: this.studyPage,
      onClose: () => this.close(),
      onVocabChanged: this.onVocabChanged,
      onHighlightRemoved: this.onHighlightRemoved,
    });
    let source = companionSourceKey(location.href);
    // 页面可能用 pushState 更新地址且不派发 popstate。
    this.routeTimer = window.setInterval(() => {
      if (!this.isOpen()) {
        this.close();
        return;
      }
      const next = companionSourceKey(location.href);
      if (next === source) return;
      source = next;
      void this.controller?.refreshContext();
    }, 300);
  }

  close(): void {
    if (this.routeTimer !== null) clearInterval(this.routeTimer);
    this.routeTimer = null;
    this.controller?.dispose();
    this.controller = null;
    this.host?.remove();
    this.host = null;
  }
}
