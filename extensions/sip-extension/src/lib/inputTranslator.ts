/**
 * [INPUT]: 可编辑区域的键盘事件、当前文字和后台翻译接口。
 * [OUTPUT]: 检测三次空格，翻译并替换当前文本。
 * [POS]: 维护输入手势与输入区域。翻译引擎由后台选择。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sendBgMessage } from "./storage.ts";
import type { LookupResponse, TranslateEngine } from "./types.ts";

export class TripleSpaceDetector {
  private timestamps: number[] = [];
  private windowMs: number;

  constructor(windowMs = 700) {
    this.windowMs = windowMs;
  }

  recordKey(key: string, nowMs: number): boolean {
    if (key !== " ") {
      this.timestamps = [];
      return false;
    }
    this.timestamps = this.timestamps.filter((t) => nowMs - t <= this.windowMs);
    this.timestamps.push(nowMs);
    if (this.timestamps.length >= 3) {
      this.timestamps = [];
      return true;
    }
    return false;
  }

  reset(): void {
    this.timestamps = [];
  }
}

export function detectInputTargetLang(text: string): "en" | "zh-CN" {
  const cjk = (text.match(/[\u4e00-\u9fff\u3040-\u30ff]/g) ?? []).length;
  return cjk >= 1 ? "en" : "zh-CN";
}

function isEditableElement(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement | HTMLElement {
  if (!el) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT") {
    const t = ((el as HTMLInputElement).type || "text").toLowerCase();
    return t === "text" || t === "search" || t === "url";
  }
  return (el as HTMLElement).isContentEditable === true;
}

function readEditableText(el: HTMLElement): string {
  if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
    return (el as HTMLInputElement | HTMLTextAreaElement).value ?? "";
  }
  return el.innerText ?? el.textContent ?? "";
}

function replaceEditableText(el: HTMLElement, nextText: string): void {
  el.focus();
  if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
    const input = el as HTMLInputElement | HTMLTextAreaElement;
    // Try execCommand first so Ctrl/Cmd+Z undo restores original input!
    input.select();
    let replaced = false;
    try {
      replaced = document.execCommand("insertText", false, nextText);
    } catch {
      replaced = false;
    }
    if (!replaced) {
      const proto =
        el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) {
        setter.call(input, nextText);
      } else {
        input.value = nextText;
      }
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return;
  }

  // contenteditable (X, Gmail, Notion, GitHub comments)
  const sel = window.getSelection();
  if (sel) {
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  let ok = false;
  try {
    ok = document.execCommand("insertText", false, nextText);
  } catch {
    ok = false;
  }
  if (!ok) {
    el.textContent = nextText;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

export class InputTranslator {
  private enabled = true;
  private engine: TranslateEngine = "auto";
  private detector = new TripleSpaceDetector(700);
  private badge: HTMLDivElement | null = null;
  private hideTimer: number | null = null;
  private busy = false;

  constructor() {
    document.addEventListener("keydown", (ev) => {
      if (!this.enabled || this.busy) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.isComposing) {
        this.detector.reset();
        return;
      }
      const target = ev.target as Element | null;
      if (!isEditableElement(target)) {
        this.detector.reset();
        return;
      }
      if (this.detector.recordKey(ev.key, Date.now())) {
        // Wait one tick so the 3rd space settles, then read & strip trailing spaces
        window.setTimeout(() => void this.translateTarget(target), 20);
      }
    }, true);
  }

  setOptions(opts: { enabled?: boolean; engine?: TranslateEngine }): void {
    if (opts.enabled !== undefined) this.enabled = opts.enabled;
    if (opts.engine) this.engine = opts.engine;
  }

  private showBadge(anchor: HTMLElement, text: string, tone: "loading" | "ok" | "err"): void {
    if (!this.badge) {
      const b = document.createElement("div");
      b.className = "sip-ext-root";
      b.style.cssText = [
        "position:fixed",
        "z-index:2147483647",
        "padding:4px 10px",
        "border-radius:999px",
        "font-size:11.5px",
        "font-weight:600",
        "pointer-events:none",
        "font-family:-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif",
        "box-shadow:0 6px 20px rgba(0,0,0,0.16)",
        "border:1px solid rgba(36,31,26,0.12)",
      ].join(";");
      document.documentElement.appendChild(b);
      this.badge = b;
    }
    const rect = anchor.getBoundingClientRect();
    const top = Math.max(8, rect.top > 36 ? rect.top - 30 : rect.bottom + 6);
    const left = Math.min(window.innerWidth - 150, Math.max(8, rect.left));
    this.badge.style.top = `${top}px`;
    this.badge.style.left = `${left}px`;
    if (tone === "ok") {
      this.badge.style.background = "#ecfdf3";
      this.badge.style.color = "#15803d";
    } else if (tone === "err") {
      this.badge.style.background = "#fef2f2";
      this.badge.style.color = "#b91c1c";
    } else {
      this.badge.style.background = "#fffdf9";
      this.badge.style.color = "#b54e0b";
    }
    this.badge.textContent = text;
    if (this.hideTimer !== null) window.clearTimeout(this.hideTimer);
    if (tone !== "loading") {
      this.hideTimer = window.setTimeout(() => {
        this.badge?.remove();
        this.badge = null;
        this.hideTimer = null;
      }, 1700);
    }
  }

  private async translateTarget(target: HTMLElement): Promise<void> {
    const raw = readEditableText(target);
    const cleaned = raw.replace(/\s{2,}$/, "").trim();
    if (cleaned.length < 2) return;
    this.busy = true;
    this.showBadge(target, "Sip 翻译中…", "loading");
    try {
      const targetLang = detectInputTargetLang(cleaned);
      const res = await sendBgMessage<LookupResponse>({
        type: "SIP_LOOKUP",
        text: cleaned,
        title: document.title,
        target: targetLang,
        engine: this.engine,
        translateOnly: true,
      });
      const tr = (res?.translation || res?.meaning || "").trim();
      if (res?.ok && tr) {
        replaceEditableText(target, tr);
        this.showBadge(target, "已替换为译文", "ok");
      } else {
        this.showBadge(target, res?.error || "翻译失败", "err");
      }
    } catch {
      this.showBadge(target, "无法连接 Sip", "err");
    } finally {
      this.busy = false;
    }
  }
}
