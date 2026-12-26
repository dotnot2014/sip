/**
 * [INPUT]: storage.ts 转发图片地址。types.ts 定义视觉解读响应。
 * [OUTPUT]: ImageOverlay 展示解读结果，支持复制与保存笔记。
 * [POS]: 内容脚本管理图片悬停入口。视觉模型请求交给后台。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sendBgMessage } from "./storage.ts";
import type { VisionExplainResponse } from "./types.ts";

const PILL_HOST_ID = "sip-ext-img-pill-host";
const RESULT_HOST_ID = "sip-ext-img-result-host";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isEligibleImage(el: Element | null): el is HTMLImageElement {
  if (!(el instanceof HTMLImageElement)) return false;
  if (!el.src || el.src.startsWith("data:image/svg")) return false;
  if (el.closest(".sip-ext-root")) return false;
  const r = el.getBoundingClientRect();
  return r.width >= 220 && r.height >= 140 && el.naturalWidth >= 260 && el.naturalHeight >= 180;
}

export class ImageOverlay {
  private enabled = true;
  private pillHost: HTMLDivElement | null = null;
  private resultHost: HTMLDivElement | null = null;
  private activeImg: HTMLImageElement | null = null;
  private hideTimer: number | null = null;

  constructor() {
    document.addEventListener("mousemove", (ev) => {
      if (!this.enabled) return;
      const target = ev.target as Element | null;
      if (target?.closest?.(`#${PILL_HOST_ID}, #${RESULT_HOST_ID}`)) {
        if (this.hideTimer !== null) {
          window.clearTimeout(this.hideTimer);
          this.hideTimer = null;
        }
        return;
      }
      if (isEligibleImage(target)) {
        if (this.hideTimer !== null) {
          window.clearTimeout(this.hideTimer);
          this.hideTimer = null;
        }
        if (this.activeImg !== target) {
          this.activeImg = target;
          this.showPill(target);
        }
      } else if (this.pillHost && this.hideTimer === null) {
        this.hideTimer = window.setTimeout(() => {
          this.hideTimer = null;
          this.hidePill();
        }, 350);
      }
    });
    document.addEventListener(
      "mousedown",
      (ev) => {
        if (!this.resultHost) return;
        const path = typeof ev.composedPath === "function" ? ev.composedPath() : [];
        if (!path.includes(this.resultHost)) this.closeResult();
      },
      true,
    );
    document.addEventListener(
      "keydown",
      (ev) => {
        if (ev.key === "Escape" && !ev.isComposing && this.resultHost) {
          ev.preventDefault();
          ev.stopPropagation();
          this.closeResult();
        }
      },
      true,
    );
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.hidePill();
  }

  private hidePill(): void {
    this.pillHost?.remove();
    this.pillHost = null;
    this.activeImg = null;
  }

  private closeResult(): void {
    this.resultHost?.remove();
    this.resultHost = null;
  }

  private showPill(img: HTMLImageElement): void {
    this.pillHost?.remove();
    const r = img.getBoundingClientRect();
    const host = document.createElement("div");
    host.id = PILL_HOST_ID;
    host.className = "sip-ext-root";
    host.style.cssText = `position:fixed;top:${Math.max(8, r.top + 8)}px;left:${Math.max(8, Math.min(window.innerWidth - 72, r.right - 64))}px;z-index:2147483641;`;
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      button {
        font-family: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
        border: 1px solid rgba(255,255,255,0.28);
        background: rgba(24, 21, 18, 0.86);
        backdrop-filter: blur(8px);
        color: #fff; border-radius: 999px; padding: 4px 10px;
        font-size: 11px; font-weight: 600; cursor: pointer;
        box-shadow: 0 4px 14px rgba(0,0,0,0.22);
        transition: background-color 0.12s ease;
      }
      button:hover { background: #e96f1a; border-color: #e96f1a; }
    `;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "译图";
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      void this.translateImageUrl(img.currentSrc || img.src, r);
    });
    shadow.appendChild(style);
    shadow.appendChild(btn);
    document.documentElement.appendChild(host);
    this.pillHost = host;
  }

  async translateImageUrl(imageUrl: string, rect?: DOMRect): Promise<void> {
    this.closeResult();
    const host = document.createElement("div");
    host.id = RESULT_HOST_ID;
    host.className = "sip-ext-root";
    const left = rect
      ? Math.max(12, Math.min(window.innerWidth - 392, rect.left))
      : Math.max(12, window.innerWidth / 2 - 190);
    const top = rect
      ? Math.max(12, Math.min(window.innerHeight - 300, rect.top + 12))
      : 80;
    host.style.cssText = `position:fixed;top:${top}px;left:${left}px;z-index:2147483647;`;
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; font-family: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif; }
      .card {
        width: 380px; max-width: calc(100vw - 24px); max-height: 70vh; overflow-y: auto;
        background: #fffdf9; color: #241f1a; border-radius: 15px;
        border: 1px solid rgba(36,31,26,0.14);
        box-shadow: 0 20px 50px rgba(20,15,10,0.24);
        padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; font-size: 12.5px; line-height: 1.55;
      }
      @media (prefers-color-scheme: dark) {
        .card { background: #1e1c19; color: #f5f2ed; border-color: rgba(255,255,255,0.14); }
        .box { background: rgba(255,255,255,0.06) !important; }
        .btn-sec { background: rgba(255,255,255,0.09) !important; color: #f5f2ed !important; }
      }
      .head { display: flex; align-items: center; justify-content: space-between; font-weight: 700; font-size: 13.5px; }
      .close { border: none; background: transparent; color: inherit; opacity: 0.65; cursor: pointer; font-size: 16px; }
      .box { background: #f8f4ee; border-radius: 10px; padding: 8px 10px; white-space: pre-wrap; }
      .badge { display: inline-block; padding: 1px 6px; border-radius: 5px; font-size: 10px; font-weight: 600; background: rgba(233,111,26,0.14); color: #b54e0b; align-self: flex-start; }
      .spinner { display: inline-block; width: 12px; height: 12px; border-radius: 999px; border: 2px solid rgba(233,111,26,0.25); border-top-color: #e96f1a; animation: sp 0.7s linear infinite; }
      @keyframes sp { to { transform: rotate(360deg); } }
      .foot { display: flex; justify-content: flex-end; gap: 6px; }
      .btn-pri, .btn-sec { border-radius: 7px; padding: 5px 10px; font-size: 11.5px; font-weight: 600; cursor: pointer; border: 1px solid transparent; }
      .btn-pri { background: #e96f1a; color: #fff; }
      .btn-sec { background: #f2ede6; color: #2d2721; }
    `;
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML = `
      <div class="head"><span>Sip 译图解读</span><button type="button" class="close">×</button></div>
      <div style="display:flex;align-items:center;gap:8px;opacity:0.75;"><span class="spinner"></span><span>正在调用 Sip 视觉模型解读图片…</span></div>
    `;
    card.querySelector(".close")?.addEventListener("click", () => this.closeResult());
    shadow.appendChild(style);
    shadow.appendChild(card);
    document.documentElement.appendChild(host);
    this.resultHost = host;

    const res = await sendBgMessage<VisionExplainResponse>({
      type: "SIP_VISION_TRANSLATE",
      imageUrl,
      pageTitle: document.title,
    }).catch<VisionExplainResponse>((e) => ({
      ok: false,
      error: e instanceof Error ? e.message : "译图失败",
    }));

    if (!this.resultHost) return;
    if (!res?.ok) {
      card.innerHTML = `
        <div class="head"><span>Sip 译图解读</span><button type="button" class="close">×</button></div>
        <div class="box" style="color:#c2410c;">${escapeHtml(res?.error || "译图失败，请确认 Sip 已配置视觉模型")}</div>
      `;
      card.querySelector(".close")?.addEventListener("click", () => this.closeResult());
      return;
    }

    const combined = [
      res.summary ? `核心：${res.summary}` : "",
      res.translatedText ? `\n译文：\n${res.translatedText}` : "",
      res.keyPoints?.length ? `\n要点：\n- ${res.keyPoints.join("\n- ")}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    card.innerHTML = `
      <div class="head"><span>Sip 译图解读</span><button type="button" class="close">×</button></div>
      ${res.summary ? `<div style="font-weight:600;">${escapeHtml(res.summary)}</div>` : ""}
      ${res.translatedText ? `<div class="box">${escapeHtml(res.translatedText)}</div>` : ""}
      ${
        res.keyPoints?.length
          ? `<div class="box"><span class="badge">要点拆解</span><ul style="margin:4px 0 0;padding-left:16px;">${res.keyPoints
              .map((kp) => `<li>${escapeHtml(kp)}</li>`)
              .join("")}</ul></div>`
          : ""
      }
      <div class="foot">
        <button type="button" class="btn-sec" data-act="copy">复制</button>
        <button type="button" class="btn-pri" data-act="save">存为 Sip 笔记</button>
      </div>
    `;
    card.querySelector(".close")?.addEventListener("click", () => this.closeResult());
    card.querySelector("[data-act='copy']")?.addEventListener("click", async () => {
      await navigator.clipboard.writeText(combined).catch(() => {});
    });
    card.querySelector("[data-act='save']")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      await sendBgMessage({
        type: "SIP_HIGHLIGHT_ADD",
        quoteOrig: document.title,
        quoteZh: combined,
        sourceKind: "article",
        sourceTitle: document.title,
        sourceUrl: location.href,
        color: "blue",
        tags: ["译图解读"],
      }).catch(() => {});
      btn.textContent = "已保存";
    });
  }
}
