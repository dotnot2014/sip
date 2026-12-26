/**
 * [INPUT]: 用户输入的检索词、结果分类和 Sip 知识检索响应。
 * [OUTPUT]: 展示当前查询结果并高亮命中关键词；Enter 或单击在 Sip 客户端直达打开，⌘↵ / Ctrl+↵ 打开原网页（无公网链接自动回退 Sip）。
 * [POS]: 由网页的工具菜单与快捷键打开，检索与桌面唤起交给后台。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sendBgMessage } from "./storage.ts";
import type { BrainSearchHitItem, SpotlightSearchResponse } from "./types.ts";

const SPOTLIGHT_ID = "sip-ext-spotlight-host";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function hasWebUrl(hit: BrainSearchHitItem): boolean {
  return Boolean(hit.url && /^https?:\/\//i.test(hit.url));
}

function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "");
}

function highlightQuery(raw: string, query: string): string {
  const safe = escapeHtml(raw);
  const tokens = Array.from(
    new Set(
      query
        .trim()
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 1),
    ),
  )
    .sort((a, b) => b.length - a.length)
    .slice(0, 6);
  if (!tokens.length) return safe;
  try {
    const escaped = tokens.map((t) => escapeHtml(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const re = new RegExp(`(${escaped.join("|")})`, "gi");
    return safe.replace(re, '<mark class="hl">$1</mark>');
  } catch {
    return safe;
  }
}

function kindLabel(kind: string): string {
  switch (kind) {
    case "article":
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
    default:
      return "资料";
  }
}

export class KnowledgeSpotlight {
  private host: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private query = "";
  private filter = "all";
  private hits: BrainSearchHitItem[] = [];
  private loading = false;
  private opening = false;
  private selectedIdx = 0;
  private debounce: number | null = null;
  private status = "";
  private readonly onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape" && !ev.isComposing && this.host) {
      ev.preventDefault();
      ev.stopPropagation();
      this.close();
    }
  };

  toggle(): void {
    if (this.host) {
      this.close();
    } else {
      this.open();
    }
  }

  open(initialQuery?: string): void {
    const seed = typeof initialQuery === "string" ? initialQuery.trim() : "";
    if (this.host) {
      if (seed) {
        this.query = seed;
        const input = this.shadow?.querySelector<HTMLInputElement>(".search");
        if (input) {
          input.value = seed;
          input.focus();
        }
        void this.runSearch();
      }
      return;
    }
    if (seed) this.query = seed;
    const host = document.createElement("div");
    host.id = SPOTLIGHT_ID;
    host.className = "sip-ext-root";
    host.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:flex-start;justify-content:center;padding-top:12vh;background:rgba(15,12,10,0.38);backdrop-filter:blur(3px);";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; font-family: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif; }
      .panel {
        width: 600px; max-width: calc(100vw - 28px); max-height: 70vh;
        background: #fffdf9; color: #241f1a; border-radius: 16px;
        border: 1px solid rgba(36,31,26,0.14);
        box-shadow: 0 28px 64px rgba(10,8,6,0.32);
        display: flex; flex-direction: column; overflow: hidden;
      }
      @media (prefers-color-scheme: dark) {
        .panel { background: #1c1a17; color: #f5f2ed; border-color: rgba(255,255,255,0.14); }
        .top, .filters, .foot { border-color: rgba(255,255,255,0.09) !important; }
        .hit.active, .hit:hover { background: rgba(233,111,26,0.16) !important; }
        .chip { background: rgba(255,255,255,0.08) !important; color: #dfd8cf !important; }
        .chip.active { background: rgba(233,111,26,0.26) !important; color: #ffab6e !important; }
        .act-btn { background: rgba(255,255,255,0.08) !important; color: #e5dfd8 !important; border-color: rgba(255,255,255,0.12) !important; }
        .act-btn:hover { background: rgba(255,255,255,0.14) !important; }
        .act-btn.primary { background: #e96f1a !important; color: #ffffff !important; border-color: transparent !important; }
        .hl { background: rgba(233,111,26,0.32) !important; }
      }
      .top {
        display: flex; align-items: center; gap: 10px; padding: 13px 16px;
        border-bottom: 1px solid rgba(36,31,26,0.08);
      }
      .search {
        flex: 1; border: none; background: transparent; color: inherit;
        font-size: 15px; outline: none;
      }
      .filters {
        display: flex; align-items: center; gap: 5px; padding: 8px 14px;
        border-bottom: 1px solid rgba(36,31,26,0.07);
      }
      .chip {
        border: 1px solid rgba(36,31,26,0.1); background: #f6f1ea; color: #4e463e;
        border-radius: 999px; font-size: 11px; font-weight: 600; padding: 3px 9px; cursor: pointer;
        transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
      }
      .chip.active { background: rgba(233,111,26,0.16); color: #b54e0b; border-color: rgba(233,111,26,0.45); }
      .list { flex: 1; overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 4px; }
      .hit {
        padding: 9px 11px; border-radius: 10px; cursor: pointer;
        display: flex; flex-direction: column; gap: 4px;
        transition: background-color 0.1s ease;
      }
      .hit.active, .hit:hover { background: rgba(233,111,26,0.08); }
      .hit-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .badge { padding: 1px 6px; border-radius: 5px; font-size: 10px; font-weight: 600; background: rgba(233,111,26,0.14); color: #b54e0b; flex-shrink: 0; }
      .title { font-size: 13px; font-weight: 700; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .act-group { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; opacity: 0.78; transition: opacity 0.12s ease; }
      .hit.active .act-group, .hit:hover .act-group { opacity: 1; }
      .act-btn {
        border: 1px solid rgba(36,31,26,0.12); background: #fff; color: #4e463e;
        border-radius: 6px; font-size: 10.5px; font-weight: 600; padding: 2px 7px;
        cursor: pointer; white-space: nowrap;
        transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
      }
      .act-btn:hover { background: rgba(36,31,26,0.05); color: #241f1a; }
      .act-btn:active { opacity: 0.78; }
      .hit.active .act-btn.primary { background: #e96f1a; border-color: transparent; color: #ffffff; }
      .hit.active .act-btn.primary:hover { background: #d56213; }
      .snip { font-size: 11.8px; opacity: 0.74; line-height: 1.5; }
      .hl { background: rgba(233,111,26,0.16); color: inherit; border-radius: 3px; padding: 0 2px; font-weight: 600; }
      .empty { padding: 28px 16px; text-align: center; font-size: 12.5px; opacity: 0.62; }
      .foot { padding: 7px 14px; font-size: 11px; opacity: 0.65; display: flex; justify-content: space-between; gap: 10px; border-top: 1px solid rgba(36,31,26,0.07); }
    `;
    shadow.appendChild(style);
    const panel = document.createElement("div");
    panel.className = "panel";
    shadow.appendChild(panel);
    host.addEventListener("mousedown", (ev) => {
      const path = typeof ev.composedPath === "function" ? ev.composedPath() : [];
      if (!path.includes(panel)) this.close();
    });
    document.addEventListener("keydown", this.onKeyDown, true);
    document.documentElement.appendChild(host);
    this.host = host;
    this.shadow = shadow;
    this.status = "";
    this.opening = false;
    this.render();
    this.shadow.querySelector<HTMLInputElement>(".search")?.focus();
    if (this.query.trim()) void this.runSearch();
  }

  close(): void {
    if (this.debounce !== null) window.clearTimeout(this.debounce);
    document.removeEventListener("keydown", this.onKeyDown, true);
    this.host?.remove();
    this.host = null;
    this.shadow = null;
  }

  private setStatus(msg: string): void {
    this.status = msg;
    const stEl = this.shadow?.querySelector(".st");
    if (stEl) stEl.textContent = msg;
  }

  private async runSearch(): Promise<void> {
    const q = this.query.trim();
    if (!q) {
      this.hits = [];
      this.loading = false;
      this.renderListOnly();
      return;
    }
    this.loading = true;
    this.renderListOnly();
    const types = this.filter === "all" ? undefined : [this.filter];
    const res = await sendBgMessage<SpotlightSearchResponse>({
      type: "SIP_KNOWLEDGE_SEARCH",
      query: q,
      types,
      limit: 16,
    }).catch(() => ({ ok: false, hits: [] }));
    this.loading = false;
    this.hits = res?.ok && Array.isArray(res.hits) ? res.hits : [];
    this.selectedIdx = 0;
    this.renderListOnly();
  }

  private async openInSip(hit: BrainSearchHitItem): Promise<void> {
    if (this.opening) return;
    this.opening = true;
    this.setStatus("正在 Sip 中打开…");
    try {
      const res = await sendBgMessage<{ ok?: boolean; error?: string }>({
        type: "SIP_KNOWLEDGE_OPEN",
        kind: hit.kind,
        id: hit.id,
        sourceKind: hit.sourceKind,
        url: hit.url,
        query: this.query.trim(),
      });
      if (res?.ok) {
        this.opening = false;
        this.close();
        return;
      }
      this.opening = false;
      this.setStatus(res?.error || "未能打开 Sip，请确认客户端已启动");
    } catch {
      this.opening = false;
      this.setStatus("未能打开 Sip，请确认客户端已启动");
    }
  }

  private openInWeb(hit: BrainSearchHitItem): void {
    if (hasWebUrl(hit) && hit.url) {
      window.open(hit.url, "_blank", "noopener,noreferrer");
      this.close();
      return;
    }
    void this.openInSip(hit);
  }

  private render(): void {
    const panel = this.shadow?.querySelector(".panel");
    if (!panel) return;
    const filters = [
      ["all", "全部"],
      ["article", "文章"],
      ["book", "电子书"],
      ["episode", "播客"],
      ["highlight", "划线"],
    ];
    const webKey = isMacPlatform() ? "⌘↵" : "Ctrl+↵";
    panel.innerHTML = `
      <div class="top">
        <span style="width:9px;height:9px;border-radius:999px;background:#e96f1a;flex-shrink:0;"></span>
        <input class="search" placeholder="检索 Sip 本地文章、电子书、播客字幕与划线笔记…" value="${escapeHtml(this.query)}" />
        <button type="button" class="chip" data-act="close">Esc</button>
      </div>
      <div class="filters">
        ${filters
          .map(
            ([id, lbl]) =>
              `<button type="button" class="chip ${this.filter === id ? "active" : ""}" data-filter="${id}">${lbl}</button>`,
          )
          .join("")}
      </div>
      <div class="list"></div>
      <div class="foot">
        <span class="st">${escapeHtml(this.status || `↑↓ 选择 · Enter 在 Sip 打开 · ${webKey} 打开网页 · Esc 关闭`)}</span>
        <span>Sip Knowledge Spotlight</span>
      </div>
    `;
    const input = panel.querySelector<HTMLInputElement>(".search")!;
    input.addEventListener("input", () => {
      this.query = input.value;
      if (this.debounce !== null) window.clearTimeout(this.debounce);
      this.debounce = window.setTimeout(() => void this.runSearch(), 220);
    });
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        this.close();
      } else if (ev.key === "ArrowDown") {
        ev.preventDefault();
        if (this.hits.length > 0) {
          this.selectedIdx = (this.selectedIdx + 1) % this.hits.length;
          this.renderListOnly();
          this.shadow?.querySelector<HTMLElement>(`.hit[data-idx="${this.selectedIdx}"]`)?.scrollIntoView?.({ block: "nearest" });
        }
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        if (this.hits.length > 0) {
          this.selectedIdx = (this.selectedIdx - 1 + this.hits.length) % this.hits.length;
          this.renderListOnly();
          this.shadow?.querySelector<HTMLElement>(`.hit[data-idx="${this.selectedIdx}"]`)?.scrollIntoView?.({ block: "nearest" });
        }
      } else if (ev.key === "Enter" && this.hits[this.selectedIdx]) {
        ev.preventDefault();
        if (ev.metaKey || ev.ctrlKey) {
          this.openInWeb(this.hits[this.selectedIdx]);
        } else {
          void this.openInSip(this.hits[this.selectedIdx]);
        }
      }
    });
    panel.querySelector("[data-act='close']")?.addEventListener("click", () => this.close());
    panel.querySelectorAll<HTMLButtonElement>("[data-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.filter = btn.dataset.filter || "all";
        panel.querySelectorAll("[data-filter]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        void this.runSearch();
      });
    });
    this.renderListOnly();
  }

  private renderListOnly(): void {
    const list = this.shadow?.querySelector(".list");
    if (!list) return;
    if (this.loading) {
      list.innerHTML = `<div class="empty">正在检索 Sip 本地知识库…</div>`;
      return;
    }
    if (!this.query.trim()) {
      list.innerHTML = `<div class="empty">输入关键词，跨模态检索你的全部 Sip 阅读资料。</div>`;
      return;
    }
    if (this.hits.length === 0) {
      list.innerHTML = `<div class="empty">未找到相关资料，换个关键词试试。</div>`;
      return;
    }
    list.innerHTML = this.hits
      .map(
        (h, i) => `<div class="hit ${i === this.selectedIdx ? "active" : ""}" data-idx="${i}">
          <div class="hit-head">
            <span class="badge">${escapeHtml(kindLabel(h.kind))}</span>
            <span class="title">${highlightQuery(h.title || "未命名", this.query)}</span>
            <span class="act-group">
              <button type="button" class="act-btn primary" data-act="open-sip" data-idx="${i}">Sip 打开</button>
              ${
                hasWebUrl(h)
                  ? `<button type="button" class="act-btn" data-act="open-web" data-idx="${i}">原网页</button>`
                  : ""
              }
            </span>
          </div>
          ${h.snippet ? `<div class="snip">${highlightQuery(h.snippet.slice(0, 160), this.query)}</div>` : ""}
        </div>`,
      )
      .join("");
    list.querySelectorAll<HTMLButtonElement>("[data-act='open-web']").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const hit = this.hits[Number(btn.dataset.idx)];
        if (hit) this.openInWeb(hit);
      });
    });
    list.querySelectorAll<HTMLButtonElement>("[data-act='open-sip']").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const hit = this.hits[Number(btn.dataset.idx)];
        if (hit) void this.openInSip(hit);
      });
    });
    list.querySelectorAll<HTMLElement>(".hit").forEach((el) => {
      el.addEventListener("click", (ev) => {
        if ((ev.target as HTMLElement)?.closest?.("[data-act]")) return;
        const hit = this.hits[Number(el.dataset.idx)];
        if (hit) void this.openInSip(hit);
      });
    });
  }
}
