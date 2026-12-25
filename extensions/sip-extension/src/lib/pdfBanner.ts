/**
 * [INPUT]: 网页地址和 PDF 或 arXiv 识别结果。
 * [OUTPUT]: 显示导入入口，点击后将地址交给 Sip。
 * [POS]: 由内容脚本挂载在来源网页。桌面端负责导入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { detectPdfOrArxivUrl } from "./readability.ts";
import { sendBgMessage } from "./storage.ts";

const PDF_BANNER_ID = "sip-ext-pdf-banner-host";

export class PdfBanner {
  private host: HTMLDivElement | null = null;
  private dismissed = false;

  maybeMount(): void {
    if (this.dismissed || this.host) return;
    const info = detectPdfOrArxivUrl(location.href, document.contentType);
    if (!info) return;

    const host = document.createElement("div");
    host.id = PDF_BANNER_ID;
    host.className = "sip-ext-root";
    host.style.cssText =
      "position:fixed;top:14px;right:16px;z-index:2147483642;";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; font-family: "LXGW WenKai", "Noto Serif SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
      .bar {
        display: flex; align-items: center; gap: 8px; padding: 8px 10px 8px 12px;
        border-radius: 12px; background: #fffdf9; color: #241f1a;
        border: 1px solid rgba(233, 111, 26, 0.34);
        box-shadow: 0 10px 28px rgba(20, 15, 10, 0.16);
        font-size: 12px;
      }
      @media (prefers-color-scheme: dark) {
        .bar { background: #1e1c19; color: #f5f2ed; border-color: rgba(255, 154, 79, 0.38); }
      }
      .dot { width: 7px; height: 7px; border-radius: 999px; background: #e96f1a; flex-shrink: 0; }
      .btn {
        border: none; border-radius: 7px; padding: 5px 10px;
        background: #e96f1a; color: #fff; font-size: 11.5px; font-weight: 600; cursor: pointer;
        transition: opacity 0.12s ease, background-color 0.12s ease;
      }
      .btn:hover { background: #d56213; }
      .btn:disabled { opacity: 0.6; cursor: default; }
      .close {
        border: none; background: transparent; color: inherit; opacity: 0.55; cursor: pointer;
        width: 22px; height: 22px; border-radius: 6px; display: inline-flex; align-items: center; justify-content: center;
      }
      .close:hover { opacity: 1; background: rgba(128,120,110,0.14); }
      .msg { font-size: 11px; color: #15803d; font-weight: 600; }
      .msg.err { color: #c2410c; }
    `;

    const bar = document.createElement("div");
    bar.className = "bar";
    const render = (state: "idle" | "busy" | "ok" | "err", msg = "") => {
      bar.innerHTML = `
        <span class="dot"></span>
        <span>${info.isArxiv ? "检测到 arXiv 论文" : "检测到 PDF 文档"}</span>
        ${
          state === "ok"
            ? `<span class="msg">已导入 Sip 书架</span>`
            : `<button type="button" class="btn" data-act="import" ${state === "busy" ? "disabled" : ""}>
                ${state === "busy" ? "导入中…" : "用 Sip 双语精读"}
              </button>`
        }
        ${state === "err" ? `<span class="msg err">${msg}</span>` : ""}
        <button type="button" class="close" data-act="close" aria-label="关闭">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      `;
      bar.querySelector("[data-act='close']")?.addEventListener("click", () => {
        this.dismissed = true;
        this.host?.remove();
        this.host = null;
      });
      bar.querySelector("[data-act='import']")?.addEventListener("click", async () => {
        render("busy");
        const title = document.title.replace(/\s*\[\d+\.\d+\]\s*/, " ").trim() || info.suggestedTitle || "";
        const res = await sendBgMessage<{ ok?: boolean; error?: string }>({
          type: "SIP_IMPORT_PDF_URL",
          url: info.pdfUrl,
          title,
        }).catch((e) => ({ ok: false, error: e instanceof Error ? e.message : "导入失败" }));
        if (res?.ok) {
          render("ok");
        } else {
          render("err", res?.error || "请先启动 Sip");
        }
      });
    };

    render("idle");
    shadow.appendChild(style);
    shadow.appendChild(bar);
    document.documentElement.appendChild(host);
    this.host = host;
  }
}
