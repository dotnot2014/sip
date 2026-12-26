/**
 * [INPUT]: 内容脚本提供网页上下文，窗口地址随页内导航变化。
 * [OUTPUT]: 在封闭的影子树中显示听写和草稿。重开时恢复原来源会话。助理从当前页取选文并定位已存划线。
 * [POS]: Safari 等无原生侧栏的浏览器使用此抽屉。只在打开期间观察当前地址。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { COMPANION_STYLES, mountCompanionBrainUI, type CompanionTab } from "./companionBrainUI.ts";
import type { StudyPage } from "./companionStudy.ts";
import { companionSourceKey, createCompanionSessions } from "./companionSessions.ts";
import type { CapturedHighlightPayload, PageContext } from "./types.ts";

const DRAWER_HOST_ID = "sip-ext-companion-drawer-host";

export class CompanionDrawer {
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

  open(): void {
    if (this.host?.isConnected) return;
    const host = document.createElement("div");
    host.id = DRAWER_HOST_ID;
    host.className = "sip-ext-root";
    host.style.cssText =
      "position:fixed;top:0;right:0;bottom:0;width:388px;max-width:94vw;z-index:2147483645;box-shadow:-1px 0 0 rgba(36,31,26,0.12),-14px 0 40px rgba(20,15,10,0.18);";
    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `:host { all: initial; } ${COMPANION_STYLES}`;
    const mount = document.createElement("div");
    mount.style.cssText = "height:100vh;width:100%;";
    shadow.appendChild(style);
    shadow.appendChild(mount);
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
