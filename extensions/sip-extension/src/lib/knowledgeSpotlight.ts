/**
 * [INPUT]: 用户输入的检索词、结果分类和 Sip 知识检索响应。
 * [OUTPUT]: 展示当前查询结果，提供类型筛选和来源入口。
 * [POS]: 由网页的工具菜单与快捷键打开，检索交给后台。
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
  private selectedIdx = 0;
  private debounce: number | null = null;
  private status = "";

  toggle(): void {
    if (this.host) {
      this.close();
    } else {
      this.open();
    }
  }

  open(): void {
    if (this.host) return;
    const host = document.createElement("div");
    host.id = SPOTLIGHT_ID;
    host.className = "sip-ext-root";
    host.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:flex-start;justify-content:center;padding-top:12vh;background:rgba(15,12,10,0.38);backdrop-filter:blur(3px);";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; font-family: "LXGW WenKai", "Noto Serif SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
      .panel {
        width: 580px; max-width: calc(100vw - 28px); max-height: 70vh;
        background: #fffdf9; color: #241f1a; border-radius: 16px;
        border: 1px solid rgba(36,31,26,0.14);
        box-shadow: 0 28px 64px rgba(10,8,6,0.32);
        display: flex; flex-direction: column; overflow: hidden;
      }
      @media (prefers-color-scheme: dark) {
        .panel { background: #1c1a17; color: #f5f2ed; border-color: rgba(255,255,255,0.14); }
        .top, .filters { border-color: rgba(255,255,255,0.09) !important; }
        .hit.active, .hit:hover { background: rgba(233,111,26,0.18) !important; }
        .chip { background: rgba(255,255,255,0.08) !important; color: #dfd8cf !important; }
        .chip.active { background: rgba(233,111,26,0.26) !important; color: #ffab6e !important; }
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
      }
      .chip.active { background: rgba(233,111,26,0.16); color: #b54e0b; border-color: rgba(233,111,26,0.45); }
      .list { flex: 1; overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 4px; }
      .hit {
        padding: 9px 11px; border-radius: 10px; cursor: pointer;
        display: flex; flex-direction: column; gap: 3px;
        transition: background-color 0.1s ease;
      }
      .hit.active, .hit:hover { background: rgba(233,111,26,0.09); }
      .hit-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .badge { padding: 1px 6px; border-radius: 5px; font-size: 10px; font-weight: 600; background: rgba(233,111,26,0.14); color: #b54e0b; }
      .title { font-size: 13px; font-weight: 700; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .snip { font-size: 11.5px; opacity: 0.72; line-height: 1.45; }
      .empty { padding: 28px 16px; text-align: center; font-size: 12.5px; opacity: 0.62; }
      .foot { padding: 7px 14px; font-size: 11px; opacity: 0.65; display: flex; justify-content: space-between; border-top: 1px solid rgba(36,31,26,0.07); }
    `;
    shadow.appendChild(style);
    const panel = document.createElement("div");
    panel.className = "panel";
    shadow.appendChild(panel);
    host.addEventListener("mousedown", (ev) => {
      if (ev.target === host) this.close();
    });
    document.documentElement.appendChild(host);
    this.host = host;
    this.shadow = shadow;
    this.status = "";
    this.render();
    this.shadow.querySelector<HTMLInputElement>(".search")?.focus();
  }

  close(): void {
    if (this.debounce !== null) window.clearTimeout(this.debounce);
    this.host?.remove();
    this.host = null;
    this.shadow = null;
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
        <span class="st">${escapeHtml(this.status || "↑↓ 选择 · Enter 复制引用 · Esc 关闭")}</span>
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
        }
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        if (this.hits.length > 0) {
          this.selectedIdx = (this.selectedIdx - 1 + this.hits.length) % this.hits.length;
          this.renderListOnly();
        }
      } else if (ev.key === "Enter" && this.hits[this.selectedIdx]) {
        void this.copyHit(this.hits[this.selectedIdx]);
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

  private async copyHit(hit: BrainSearchHitItem): Promise<void> {
    const citation = [
      hit.title,
      hit.snippet ? hit.snippet.slice(0, 240) : "",
      hit.url ? `来源：${hit.url}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    await navigator.clipboard.writeText(citation).catch(() => {});
    this.status = "已复制引用到剪贴板";
    const stEl = this.shadow?.querySelector(".st");
    if (stEl) stEl.textContent = this.status;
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
            <span class="title">${escapeHtml(h.title || "未命名")}</span>
            ${
              h.url && /^https?:\/\//i.test(h.url)
                ? `<a href="${escapeHtml(h.url)}" target="_blank" rel="noopener noreferrer" style="font-size:11px;color:#b54e0b;text-decoration:none;">打开</a>`
                : ""
            }
          </div>
          ${h.snippet ? `<div class="snip">${escapeHtml(h.snippet.slice(0, 160))}</div>` : ""}
        </div>`,
      )
      .join("");
    list.querySelectorAll<HTMLElement>(".hit").forEach((el) => {
      el.addEventListener("click", (ev) => {
        if ((ev.target as HTMLElement).tagName === "A") return;
        const idx = Number(el.dataset.idx);
        if (this.hits[idx]) void this.copyHit(this.hits[idx]);
      });
    });
  }
}
