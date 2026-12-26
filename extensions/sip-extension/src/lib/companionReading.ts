/**
 * [INPUT]: ExtSettings 提供伴读偏好。storage 提供增量写入和跨窗口通知。
 * [OUTPUT]: loadWenKai 供播放器和伴读按需加载文楷。提供排版控件、即时预览和阅读位置保护。滑动结束或停顿后写入字号。
 * [POS]: 设置页、侧栏与抽屉共用排版。界面重绘不持有偏好。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ExtSettings } from "./types.ts";
import { getBrowserRuntime, sendBgMessage, watchSettings } from "./storage.ts";

const fonts = {
  sans: '"Noto Sans SC", "Noto Sans CJK SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
  wenkai: '"LXGW WenKai", "Sip WenKai", "Kaiti SC", KaiTi, serif',
  serif: 'Georgia, "Noto Serif SC", "Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", SimSun, serif',
};
const leading = [[1.48, "紧凑"], [1.68, "舒适"], [1.92, "舒展"]] as const;
const spacing = [[0.5, "紧凑"], [0.8, "适中"], [1.2, "宽裕"]] as const;
type Reading = Required<Pick<ExtSettings, "companionFont" | "companionFontSize" | "companionLineHeight" | "companionParaSpacing">>;

export function readingPrefs(raw: Partial<ExtSettings> = {}): Reading {
  const size = raw.companionFontSize;
  return {
    companionFont: raw.companionFont === "serif" || raw.companionFont === "wenkai" ? raw.companionFont : "sans",
    companionFontSize: typeof size === "number" && Number.isFinite(size) ? Math.min(20, Math.max(12, Math.round(size * 2) / 2)) : 15,
    companionLineHeight: leading.find(([v]) => v === raw.companionLineHeight)?.[0] ?? 1.68,
    companionParaSpacing: spacing.find(([v]) => v === raw.companionParaSpacing)?.[0] ?? 0.8,
  };
}

function choices(label: string, key: string, items: readonly (readonly [number | string, string])[]): string {
  const buttons = items.map(([v, name]) => `<button type="button" data-${key}="${v}">${name}</button>`).join("");
  return `<div class="cr-row"><span>${label}</span><div class="cr-group" role="group" aria-label="${label}">${buttons}</div></div>`;
}

export function readingControls(full = false): string {
  const id = full ? "fontSizeRange" : "cbFontSize";
  return `<section class="cr-controls" aria-label="对话排版">
    <div class="cr-sample"><p>慢读，细品。</p><p>Read <strong>slowly</strong>.</p></div>
    ${choices("字体", "font", [["sans","黑体"], ["wenkai","文楷"], ["serif","宋体"]])}
    <div class="cr-row">
      <label for="${id}">字号</label>
      <div class="cr-size">
        <button type="button" aria-label="减小字号" data-step="-0.5">A</button>
        <input id="${id}" aria-label="对话字号" type="range" min="12" max="20" step="0.5">
        <button type="button" aria-label="增大字号" data-step="0.5">A</button>
        <output for="${id}"></output>
      </div>
    </div>
    ${choices("行高", "leading", leading)}
    ${choices("段距", "spacing", spacing)}
    <div class="cr-end"><span role="status"></span><button type="button" data-reading-reset>恢复默认</button></div>
  </section>`;
}

// 只在选用文楷时加载随包字体。封闭影子树也使用所属文档的字体集合。
const loaded = new WeakSet<Document>();
export function loadWenKai(doc: Document) {
  const runtime = getBrowserRuntime()?.runtime as { getURL?: (path: string) => string } | undefined;
  if (!doc.fonts || !runtime?.getURL || loaded.has(doc) || typeof FontFace === "undefined") return;
  const face = new FontFace("Sip WenKai", `url("${runtime.getURL("wenkai.woff2")}")`, { display: "swap" });
  loaded.add(doc);
  doc.fonts.add(face);
  void face.load().catch(() => { doc.fonts.delete(face); loaded.delete(doc); });
}

export function createReading(root: HTMLElement, changed?: (prefs: Reading) => void) {
  let prefs = readingPrefs();
  let pending: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;
  let writing = 0;
  function apply(keepPlace = false) {
    const shell = root.querySelector<HTMLElement>(".cb-shell") ?? root;
    const box = root.querySelector<HTMLElement>(".cr-controls");
    const body = keepPlace ? shell.querySelector<HTMLElement>(".cb-body") : null;
    const top = body?.getBoundingClientRect?.().top ?? 0;
    const atEnd = body && body.scrollHeight - body.scrollTop - body.clientHeight < 3;
    const anchor = body && !atEnd && body.scrollTop > 0
      ? Array.from(body.querySelectorAll<HTMLElement>(".cb-chat-user,.cb-md > *, .cb-chat-tr-text")).find(el => el.getBoundingClientRect().bottom > top)
      : null;
    const before = anchor?.getBoundingClientRect().top ?? 0;
    const {companionFont: font, companionFontSize: size, companionLineHeight: height, companionParaSpacing: gap} = prefs;
    if (font === "wenkai" || box) loadWenKai(root.ownerDocument);
    shell.style.setProperty("--cb-chat-font", fonts[font]);
    shell.style.setProperty("--cb-font-reading", fonts[font]);
    shell.style.setProperty("--cb-chat-size", size + "px");
    shell.style.setProperty("--cb-leading", String(height));
    shell.style.setProperty("--cb-spacing", gap + "em");
    if (body && atEnd) body.scrollTop = body.scrollHeight;
    else if (body && anchor) body.scrollTop += anchor.getBoundingClientRect().top - before;
    if (!box) return;
    box.querySelectorAll<HTMLButtonElement>("[data-font],[data-leading],[data-spacing]").forEach(btn => {
      const d = btn.dataset;
      btn.setAttribute("aria-pressed", String(d.font === font || d.leading === String(height) || d.spacing === String(gap)));
      if (d.font) btn.style.fontFamily = fonts[d.font as keyof typeof fonts];
    });
    const slider = box.querySelector("input")!;
    if (slider.value !== String(size)) slider.value = String(size);
    slider.setAttribute("aria-valuetext", size + " 像素");
    box.querySelector("output")!.textContent = size + "px";
    box.querySelectorAll<HTMLButtonElement>("[data-step]").forEach(b => {
      b.disabled = Number(b.dataset.step) < 0 ? size <= 12 : size >= 20;
    });
  }

  function update(next: Partial<ExtSettings>) {
    if (pending || writing) return;
    const value = readingPrefs(next);
    if ((Object.keys(value) as (keyof Reading)[]).every(k => prefs[k] === value[k])) return;
    prefs = value;
    revision++;
    changed?.(prefs);
    apply(true);
  }
  const unsubscribe = watchSettings(update);

  async function save(patch: Partial<Reading>) {
    const current = ++revision;
    if (pending) {
      clearTimeout(pending);
      pending = undefined;
      patch = { companionFontSize: prefs.companionFontSize, ...patch };
    }
    prefs = readingPrefs({ ...prefs, ...patch });
    changed?.(prefs);
    apply(true);
    writing++;
    let failed = false;
    try {
      const res = await sendBgMessage<{ok?: boolean}>({ type: "SIP_SAVE_SETTINGS", patch });
      failed = !res?.ok;
    } catch { failed = true; }
    finally { writing--; }
    const status = root.querySelector(".cr-end [role=status]");
    if (status && current === revision) status.textContent = failed ? "未能保存，请重试" : "";
  }

  function bind() {
    apply();
    const box = root.querySelector<HTMLElement>(".cr-controls");
    if (!box) return;
    const slider = box.querySelector("input")!;
    slider.addEventListener("input", () => {
      clearTimeout(pending);
      pending = setTimeout(() => void save({}), 250);
      prefs.companionFontSize = Number(slider.value);
      apply(true);
    });
    slider.addEventListener("change", () => { if (pending) void save({}); });
    box.addEventListener("click", ev => {
      const btn = (ev.target as Element).closest("button");
      if (!btn) return;
      const {font, leading, spacing, step, readingReset} = btn.dataset;
      if (font) void save({ companionFont: font as Reading["companionFont"] });
      else if (step) void save({ companionFontSize: prefs.companionFontSize + Number(step) });
      else if (leading) void save({ companionLineHeight: Number(leading) });
      else if (spacing) void save({ companionParaSpacing: Number(spacing) });
      else if (readingReset !== undefined) void save(readingPrefs());
    });
  }

  return {
    bind, update, dispose() { unsubscribe(); if (pending) void save({}); },
    revision: () => revision,
  };
}
