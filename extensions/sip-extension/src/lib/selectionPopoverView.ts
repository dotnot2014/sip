/**
 * [INPUT]: 选区卡状态、查询响应、多引擎并行槽位与内联朗读状态。
 * [OUTPUT]: 无蓝框暖白纸面卡片。原文默认单行可点击展开。提供 Bob 式多引擎勾选并行对照与选用，以及标明本机或云端服务的卡片内联朗读控制条。底部提供「快速追问」输入框直达侧边栏。
 * [POS]: 展示查词、多引擎并行翻译、内联朗读、追问与笔记状态。快捷键和桥接写入由控制器负责。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { TranslatedSelection } from "./selectionAnchor.ts";
import { SELECTION_ENGINE_LABELS, type SelectionEngineChoice } from "./selectionEngineChoice.ts";
import { cleanEngineDisplayLabel, currentTranslation, isAnalyzableSentence, isShortEnglishTerm, lookupTextResult, POPOVER_FONT_SCALES, type CardUiState, type PopoverOpenOptions } from "./selectionPopoverModel.ts";
import type { LookupResponse, TranslateEngine } from "./types.ts";

export function replacePopoverCardHtml(card: HTMLElement, html: string): void {
  const root = card.getRootNode();
  const active = root instanceof ShadowRoot ? root.activeElement : null;
  const preserveFocus = active && card.contains(active);
  const control = preserveFocus
    ? active.getAttributeNames().find((name) => name.startsWith("data-"))
    : undefined;
  const value = control ? active?.getAttribute(control) : undefined;
  const caret = active instanceof HTMLInputElement ? [active.selectionStart, active.selectionEnd] as const : null;
  const scrollTop = card.querySelector(".body")?.scrollTop ?? 0;

  card.innerHTML = html;
  const body = card.querySelector(".body");
  if (body) body.scrollTop = scrollTop;
  if (!preserveFocus) return;

  const replacement = control && value
    ? card.querySelector<HTMLElement>(`[${control}="${CSS.escape(value)}"]:not(:disabled)`)
    : null;
  (replacement ?? card).focus({ preventScroll: true });
  if (replacement instanceof HTMLInputElement && caret) replacement.setSelectionRange(caret[0], caret[1]);
  // 新增的保存回执会占掉一行。仅滚动卡片，让正在编辑的控件留在可视区域。
  if (body && replacement && body !== replacement && body.contains(replacement)) {
    const bounds = body.getBoundingClientRect();
    const field = replacement.getBoundingClientRect();
    if (field.bottom > bounds.bottom - 4) body.scrollTop += field.bottom - bounds.bottom + 4;
    else if (field.top < bounds.top + 4) body.scrollTop -= bounds.top - field.top + 4;
  }
}

function sourceKindBadge(kind?: string): string {
  switch (kind) {
    case "youtube":
      return "YouTube";
    case "bilibili":
      return "B站";
    case "netflix":
      return "Netflix";
    case "book":
      return "电子书";
    case "media":
      return "播客";
    case "article":
      return "文章";
    case "web":
      return "网页";
    default:
      return "记录";
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function savedBanner(state: CardUiState, label: string, chosen = ""): string {
  if (!state.savedHighlight) return "";
  const stored = state.savedHighlight.quoteZh?.trim() ?? "";
  const changed = chosen && stored !== chosen;
  return `<div class="saved-banner">
    <div class="saved-head">
      <span role="status">${label}</span>
      <div class="foot-group">
        <button type="button" class="audio-pill" data-act="jump-saved">定位原文</button>
      </div>
    </div>
    ${changed || state.updatingTranslation ? `<div class="saved-choice">
      <span class="muted">${stored ? "已存译文 · " + escapeHtml(stored) : "原划线还没有译文"}</span>
      <button type="button" class="btn-sec" data-act="update-translation" ${state.updatingTranslation ? "disabled" : ""}>
        ${state.updatingTranslation ? "更新中…" : stored ? "更新划线译文" : "补上这版译文"}
      </button>
    </div>` : ""}
    ${state.translationMessage ? `<span role="status">${escapeHtml(state.translationMessage)}</span>` : ""}
    <div class="hl-bar">
      <input class="hl-note-input" data-role="quick-note" aria-label="批注"
        placeholder="补充一句批注" value="${escapeHtml(state.hlNote ?? "")}" />
      <button type="button" class="btn-sec" data-act="save-note" ${state.savingNote ? "disabled" : ""}>
        ${state.savingNote ? "保存中…" : "保存批注"}
      </button>
    </div>
    ${state.noteSavedMsg ? `<span class="muted" role="status" data-note-status>${escapeHtml(state.noteSavedMsg)}</span>` : ""}
  </div>`;
}


export function translatedCardHtml(state: CardUiState, selection: TranslatedSelection): string {
  const preview = Array.from(selection.selected);
  const shortPreview = preview.length > 240 ? preview.slice(0, 240).join("") + "…" : selection.selected;
  return `
    <div class="head">
      <div class="head-top">
        <span class="term">双语摘录</span>
        <button type="button" class="icon-btn" data-act="close" aria-label="关闭 (Esc)">×</button>
      </div>
    </div>
    <div class="body" data-role="card-body" tabindex="-1" role="region" aria-label="卡片内容">
      <div class="box">
        <div class="muted">所选译文</div>
        <div>${escapeHtml(shortPreview)}</div>
      </div>
      <div class="muted">${selection.kind === "paragraph" ? "保存本段的完整原文和现有译文。" : escapeHtml(selection.message)}</div>
      ${savedBanner(state, "已保存整段双语")}
    </div>
    <div class="foot">
      <div class="foot-row">
        <button type="button" class="btn-sec" data-act="copy">复制所选文字</button>
        ${selection.kind === "paragraph" && !state.saved
          ? `<button type="button" class="btn-pri" data-act="save-quote" ${state.savingHighlight ? "disabled" : ""}>
              ${state.savingHighlight ? "保存中…" : "保存整段双语"}
            </button>`
          : `<button type="button" class="btn-pri" data-act="continue">继续阅读</button>`}
      </div>
      ${state.statusText ? `<div class="muted" role="status">${escapeHtml(state.statusText)}</div>` : ""}
    </div>`;
}

export function lookupCardView(
  opts: PopoverOpenOptions,
  data: LookupResponse | null,
  state: CardUiState,
  engineChoice: SelectionEngineChoice,
) {
  const atlas = state.atlas;
  const isTerm = isShortEnglishTerm(opts.text);
  const fontSize = state.fontSize ?? "md";
  const fontMeta = POPOVER_FONT_SCALES[fontSize] ?? POPOVER_FONT_SCALES.md;
  const title = data?.dict?.lemma || data?.lemma || atlas?.word || (isTerm ? opts.text : "语境释义");
  const ipa = data?.dict?.ipa || data?.phonetic || state.instantDict?.ipa || atlas?.us || atlas?.uk || "";
  const engines = Object.entries(SELECTION_ENGINE_LABELS) as Array<[TranslateEngine, string]>;
  const activeEngines = engineChoice.activeEngines?.length ? engineChoice.activeEngines : [engineChoice.current];
  const isMulti = activeEngines.length >= 2;
  const { current: engine } = engineChoice;
  const primaryEng = state.preferredEngine && activeEngines.includes(state.preferredEngine)
    ? state.preferredEngine
    : activeEngines[0];
  const rawSourceLabel = (data?.ok && (data.engineLabel || data.engine))
    ? (data.engineLabel || data.engine || "")
    : SELECTION_ENGINE_LABELS[engine];
  const sourceLabel = cleanEngineDisplayLabel(rawSourceLabel) || SELECTION_ENGINE_LABELS[engine];
  const hasIpaRow = Boolean(ipa || isTerm || (atlas?.id && (atlas.hasUk || atlas.hasUs)));
  const mainTranslation = currentTranslation(data, state) || lookupTextResult(data);
  const missingWord = data?.errorCode === "dictionary_miss"
    || (isTerm && data?.engine === "offline" && !lookupTextResult(data) && !data?.dict?.meaning);
  const noTranslation = !isTerm && !lookupTextResult(data);
  const vocab = data?.vocab;
  const contexts = vocab?.contexts ?? [];
  const tts = state.tts;
  const ttsActive = Boolean(tts && (tts.status === "loading" || tts.status === "playing" || tts.status === "paused"));
  const anySlotLoading = isMulti
    ? activeEngines.every((eng) => state.engineResults?.[eng]?.loading !== false)
    : state.loading;
  const hasLookupOk = Boolean(data?.ok || Object.values(state.engineResults ?? {}).some((s) => s?.data?.ok));
  const reviewExpanded = Boolean(vocab && (vocab.due || state.reviewOpen));

  const renderWordAudioPill = (kind: "us" | "uk") => {
    const label = kind === "us" ? "美" : "英";
    const isPlaying = state.audioPlaying === kind;
    const isLoading = state.audioLoading === kind;
    const cls = isPlaying ? " playing" : isLoading ? " loading" : "";
    const aria = isPlaying ? `正在朗读${label}音，点击停止` : `${label}式发音`;
    return `<button type="button" class="audio-pill${cls}" data-word-audio="${kind}" aria-pressed="${isPlaying ? "true" : "false"}" aria-label="${aria}"><span class="aud-ico"><svg class="aud-spk" width="10.5" height="10.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg><span class="aud-eq" aria-hidden="true"><span></span><span></span><span></span></span></span><span class="aud-lbl">${label}</span></button>`;
  };

  const splitCollocation = (raw: string): [string, string] => {
    const parts = raw.split(/\s*[|｜]\s*/);
    if (parts.length >= 2) return [parts[0].trim(), parts.slice(1).join(" · ").trim()];
    return [raw.trim(), ""];
  };

  const renderSingleError = (d: LookupResponse | null | undefined, retryAttr: string) => `<div class="box">
      <span style="color:#c2410c;font-size:12px;">${escapeHtml(missingWord
        ? "离线词典未找到这个词"
        : d?.errorCode === "consent_required"
          ? "未连接 Sip：允许启用免费在线翻译（文本将发往外部服务）？"
          : d?.error || (d?.offline ? "无法连接 Sip，请确认客户端已打开" : "暂时没有可用译文"))}</span>
      <div style="margin-top:4px;display:flex;gap:6px;flex-wrap:wrap;">${d?.errorCode === "consent_required"
        ? `<button type="button" class="btn-sec" data-act="consent-translate">允许并翻译</button>
           <button type="button" class="btn-sec" data-act="reconnect" ${state.reconnecting ? "disabled" : ""}>${state.reconnecting ? "重连中…" : "重新连接 Sip"}</button>`
        : d?.offline
          ? `<button type="button" class="btn-sec" data-act="reconnect" ${state.reconnecting ? "disabled" : ""}>${state.reconnecting ? "重连中…" : "重新连接 Sip"}</button>`
          : `<button type="button" class="btn-sec" ${retryAttr}>${isTerm ? "重试查词" : "重试"}</button>`}</div>
    </div>`;

  const renderTtsBar = () => {
    if (!tts || tts.status === "idle") return "";
    const isErr = tts.status === "error";
    const pct = tts.total > 1 ? Math.round((tts.currentIndex / tts.total) * 100) : 0;
    const label = isErr
      ? tts.error || "朗读不可用"
      : tts.status === "loading"
        ? `${tts.mode !== "browser" && tts.modelLabel ? tts.modelLabel : "准备朗读"}…${tts.total > 1 ? ` ${tts.currentIndex}/${tts.total}` : ""}`
        : tts.status === "paused"
          ? `已暂停${tts.total > 1 ? ` · ${tts.currentIndex}/${tts.total}` : ""}`
          : `${tts.mode !== "browser" ? (tts.modelLabel || "本机朗读") : "浏览器朗读"}${tts.total > 1 ? ` · ${tts.currentIndex}/${tts.total}` : "中"}`;
    const playIcon = `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
    const pauseIcon = `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`;
    return `<div class="tts-bar ${isErr ? "err" : ""}" role="status" aria-live="polite">
      ${tts.status === "loading" ? `<span class="spinner" aria-hidden="true"></span>` : ""}
      ${tts.status === "playing" || tts.status === "paused"
        ? `<button type="button" class="tts-btn" data-act="tts-toggle-pause" aria-label="${tts.status === "paused" ? "继续朗读" : "暂停朗读"}">${tts.status === "paused" ? playIcon : pauseIcon}</button>`
        : ""}
      <span class="tts-label">${escapeHtml(label)}</span>
      ${!isErr && tts.total > 1 ? `<span class="tts-progress" aria-hidden="true"><i style="width:${pct}%"></i></span>` : ""}
      <button type="button" class="tts-stop" data-act="tts-stop" aria-label="停止朗读">${isErr ? "关闭" : "停止"}</button>
    </div>`;
  };

  const renderMultiStack = () => {
    const validCount = activeEngines.filter((eng) => lookupTextResult(state.engineResults?.[eng]?.data)).length;
    return `<div class="tr-stack" role="region" aria-label="多引擎并行译文">
      ${activeEngines.map((eng) => {
        const slot = state.engineResults?.[eng];
        const loading = slot ? slot.loading : state.loading;
        const slotData = slot?.data ?? null;
        const tr = lookupTextResult(slotData);
        const rawSlotLabel = (slotData?.ok && (slotData.engineLabel || slotData.engine))
          ? (slotData.engineLabel || slotData.engine || SELECTION_ENGINE_LABELS[eng])
          : SELECTION_ENGINE_LABELS[eng];
        const slotLabel = cleanEngineDisplayLabel(rawSlotLabel) || SELECTION_ENGINE_LABELS[eng];
        const isPreferred = eng === primaryEng;
        const isCopied = state.copiedEngine === eng;
        return `<div class="tr-block ${isPreferred ? "is-primary" : ""}" data-engine-block="${eng}">
          <div class="tr-block-head">
            <div class="tr-block-title">
              <span class="badge ${isPreferred ? "" : "neutral"}">${escapeHtml(slotLabel)}</span>
              ${tr && validCount >= 2
                ? isPreferred
                  ? `<span class="tr-picked">已选用</span>`
                  : `<button type="button" class="tr-adopt" data-adopt-engine="${eng}">选用</button>`
                : ""}
            </div>
            <div class="tr-block-acts">
              ${tr
                ? `<button type="button" class="meta-btn icon-only ${isCopied ? "ok" : ""}" data-copy-engine="${eng}" aria-label="${isCopied ? "已复制" : `复制 ${slotLabel} 译文`}">${isCopied
                  ? `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`
                  : `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`}</button>`
                : ""}
              <button type="button" class="meta-btn icon-only" data-retry-engine="${eng}" aria-label="重试 ${slotLabel}" ${loading ? "disabled" : ""}><svg width="11.5" height="11.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg></button>
              <button type="button" class="meta-btn icon-only" data-remove-engine="${eng}" aria-label="移除 ${slotLabel}"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
            </div>
          </div>
          <div class="tr-block-body">
            ${loading
              ? `<div class="tr-loading"><span class="spinner"></span><span class="muted">翻译中…</span></div>`
              : tr
                ? `<div class="${isPreferred ? "main-tr" : "tr-block-text"}" aria-live="polite">${escapeHtml(tr)}</div>`
                : `<div class="tr-err">
                    <span>${escapeHtml(slotData?.errorCode === "consent_required" ? "需要允许在线翻译" : slotData?.error || (slotData?.offline ? "无法连接 Sip" : "暂无译文"))}</span>
                    ${slotData?.errorCode === "consent_required"
                      ? `<button type="button" class="audio-pill" data-act="consent-translate">允许并翻译</button>`
                      : slotData?.offline
                        ? `<button type="button" class="audio-pill" data-act="reconnect" ${state.reconnecting ? "disabled" : ""}>重连 Sip</button>`
                        : `<button type="button" class="audio-pill" data-retry-engine="${eng}">重试</button>`}
                  </div>`}
          </div>
        </div>`;
      }).join("")}
    </div>`;
  };

  const renderEngineMenu = () => state.engineMenuOpen
    ? `<div class="engine-menu" role="menu" aria-label="选择翻译引擎">
        <div class="engine-menu-hint">勾选多个引擎，并行对照翻译</div>
        <div class="engine-menu-grid">
          ${engines
            .map(([id, lbl]) => {
              const checked = activeEngines.includes(id);
              const locked = checked && activeEngines.length <= 1;
              return `<button type="button" class="engine-opt ${checked ? "active" : ""}" role="menuitemcheckbox" data-engine="${id}" aria-checked="${checked}" aria-disabled="${locked}">
                <span class="engine-check ${checked ? "checked" : ""}" aria-hidden="true">${checked ? `<svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>` : ""}</span>
                <span>${lbl}</span>
              </button>`;
            })
            .join("")}
        </div>
      </div>`
    : "";

  const html = `
    <div class="head">
      <div class="head-grip" aria-hidden="true"><svg width="16" height="8" viewBox="0 0 24 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="6" cy="3" r="1"/><circle cx="12" cy="3" r="1"/><circle cx="18" cy="3" r="1"/><circle cx="6" cy="9" r="1"/><circle cx="12" cy="9" r="1"/><circle cx="18" cy="9" r="1"/></svg></div>
      <div class="head-top">
        <div class="title-row">
          <span class="term">${escapeHtml(title)}</span>
          ${atlas?.cefr ? `<span class="badge blue">${escapeHtml(atlas.cefr)}</span>` : ""}
          ${atlas?.topicZh ? `<span class="badge neutral">${escapeHtml(atlas.topicZh)}</span>` : ""}
          ${
            !isTerm
              ? `<button type="button" class="icon-btn ${ttsActive ? "speaking" : ""}" data-act="speak" data-no-drag aria-pressed="${ttsActive}" aria-label="${ttsActive ? "停止朗读" : "内联朗读选文"}">${
                  ttsActive
                    ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>`
                    : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`
                }</button>`
              : ""
          }
        </div>
        <div class="head-actions">
          <button type="button" class="icon-btn font-btn ${fontSize !== "md" ? "active" : ""}" data-act="cycle-font" data-no-drag data-tip="字号 · ${fontMeta.label}" aria-label="切换字号（当前：${fontMeta.label}）">Aa</button>
          <button type="button" class="icon-btn ${state.pinned ? "pinned" : ""}" data-act="toggle-pin" data-no-drag aria-pressed="${Boolean(state.pinned)}" aria-label="${state.pinned ? "取消固定" : "固定弹窗"}">${
            state.pinned
              ? `<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`
              : `<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`
          }</button>
          <button type="button" class="icon-btn" data-act="close" data-no-drag aria-label="关闭 (Esc)"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
        </div>
      </div>
      ${
        hasIpaRow
          ? `<div class="head-sub">
              <div class="ipa-row">
                ${ipa ? `<span class="ipa">/${escapeHtml(ipa.replace(/^\/|\/$/g, ""))}/</span>` : ""}
                ${isTerm ? `${renderWordAudioPill("us")}${renderWordAudioPill("uk")}` : ""}
              </div>
            </div>`
          : ""
      }
    </div>
    <div class="body" data-role="card-body" tabindex="-1" role="region" aria-label="卡片内容">
      ${renderTtsBar()}
      ${
        data?.phrase?.meaning
          ? `<div class="box" style="background:rgba(59,130,246,0.08);border-color:rgba(59,130,246,0.22);">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                <div><span class="badge blue">所在短语</span> <b style="font-size:12.5px;">${escapeHtml(data.phrase.text)}</b></div>
                <button type="button" class="audio-pill" data-act="save-phrase" ${state.phraseSaved ? "disabled" : ""}>${state.phraseSaved ? "已收藏" : "收藏短语"}</button>
              </div>
              <div style="font-size:12px;">${escapeHtml(data.phrase.meaning)}</div>
            </div>`
          : ""
      }
      ${
        !isTerm
          ? `<button type="button" class="orig-strip ${state.origExpanded ? "expanded" : ""}" data-act="toggle-orig" aria-expanded="${Boolean(state.origExpanded)}">
              <span class="orig-tag">原文</span>
              <span class="orig-preview">${escapeHtml(opts.text)}</span>
              <svg class="orig-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
            </button>`
          : ""
      }
      ${
        anySlotLoading && state.instantDict
          ? `<div class="instant-dict">
              <div class="main-tr">${escapeHtml(state.instantDict.meaning)}</div>
              <div class="instant-meta"><span class="spinner"></span><span>本地速查 · 正在补全语境…</span></div>
            </div>`
          : isMulti
            ? renderMultiStack()
            : state.loading
              ? `<div style="display:flex;align-items:center;gap:8px;padding:6px 0;"><span class="spinner"></span><span class="muted">正在查询语境释义…</span></div>`
              : !data?.ok || missingWord || noTranslation
                ? renderSingleError(data, `data-act="retry-lookup"`)
                : `
                  <div class="sense-row">
                    ${
                      atlas?.imageDataUrl
                        ? `<img class="atlas-img" src="${atlas.imageDataUrl}" alt="${escapeHtml(title)}" />`
                        : ""
                    }
                    <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:5px;">
                      ${
                        data.dict?.meaning
                          ? `<div class="dict-inline">
                              <span class="badge neutral">词典${data.dict.tagLabel ? " · " + escapeHtml(data.dict.tagLabel) : ""}</span>
                              <div class="dict-meaning">${escapeHtml(data.dict.meaning)}</div>
                            </div>`
                          : ""
                      }
                      ${
                        lookupTextResult(data) && lookupTextResult(data) !== data.dict?.meaning
                          ? `<div class="main-tr" aria-live="polite">${escapeHtml(lookupTextResult(data))}</div>`
                          : !data.dict?.meaning
                            ? `<div class="main-tr" aria-live="polite">${escapeHtml(lookupTextResult(data) || "暂无结果")}</div>`
                            : ""
                      }
                    </div>
                  </div>
                  ${data.note ? `<div class="muted">${escapeHtml(data.note)}</div>` : ""}
                `
      }
      ${
        !state.loading || isMulti
          ? `<div class="tr-meta">
              <div class="tr-meta-left">
                ${
                  !isMulti
                    ? `<button type="button" class="meta-btn icon-only" data-act="copy" aria-label="复制"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg></button>`
                    : ""
                }
                <button type="button" class="meta-btn icon-only" data-act="retry-lookup" aria-label="${isMulti ? "全部重新翻译" : "重新翻译"}"><svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg></button>
              </div>
              <button type="button" class="meta-btn engine-trigger ${state.engineMenuOpen ? "active" : ""}" data-act="toggle-engine-menu" aria-haspopup="menu" aria-expanded="${Boolean(state.engineMenuOpen)}">
                <span>${isMulti ? `已选 ${activeEngines.length} 个引擎` : `翻译 · ${escapeHtml(sourceLabel)}`}</span>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
              </button>
            </div>
            ${renderEngineMenu()}`
          : ""
      }
      ${
        vocab
          ? `<div class="vocab-bar ${vocab.due ? "is-due" : ""}">
              <div class="vocab-head">
                <span class="vocab-label">${vocab.due ? "今日待复习 · " : "已在生词本 · "}遇到 ${vocab.contextsCount || 1} 次</span>
                <button type="button" class="vocab-toggle" data-act="toggle-review" aria-expanded="${reviewExpanded}">
                  <span>${reviewExpanded ? "收起评分" : "复习评分"}</span>
                  <svg class="orig-chevron" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
                </button>
              </div>
              ${
                reviewExpanded
                  ? `<div class="fsrs-row" role="group" aria-label="复习评分">
                      ${(
                        [
                          [1, "重来"],
                          [2, "困难"],
                          [3, "良好"],
                          [4, "简单"],
                        ] as const
                      )
                        .map(
                          ([grade, lbl]) =>
                            `<button type="button" class="fsrs-btn" data-rate="${grade}" ${state.ratingBusy != null ? "disabled" : ""}>${state.ratingBusy === grade ? "记录中…" : lbl}</button>`,
                        )
                        .join("")}
                    </div>`
                  : ""
              }
              ${state.fsrsLabel ? `<span class="vocab-done" role="status">${escapeHtml(state.fsrsLabel)}</span>` : ""}
            </div>`
          : ""
      }
      ${savedBanner(state, state.savedHighlight?.quoteZh?.trim() ? "已高亮保存" : "原文已保存", currentTranslation(data, state))}
      ${
        atlas && ((atlas.collocations?.length ?? 0) > 0 || (atlas.family?.length ?? 0) > 0 || atlas.tip)
          ? `<div class="atlas-meta">
              ${
                (atlas.collocations?.length ?? 0) > 0
                  ? `<div class="coll-list">
                      <span class="atlas-sec-lbl">常用搭配</span>
                      ${atlas.collocations!
                        .slice(0, 4)
                        .map((c) => {
                          const [en, zh] = splitCollocation(c);
                          return `<div class="coll-row"><span class="coll-en">${escapeHtml(en)}</span>${zh ? `<span class="coll-zh">${escapeHtml(zh)}</span>` : ""}</div>`;
                        })
                        .join("")}
                    </div>`
                  : ""
              }
              ${
                (atlas.family?.length ?? 0) > 0
                  ? `<div class="chips"><span class="muted" style="margin-right:2px;">词族</span>${atlas.family!
                      .slice(0, 4)
                      .map((f) => `<span class="chip mono">${escapeHtml(f)}</span>`)
                      .join("")}</div>`
                  : ""
              }
              ${atlas.tip ? `<div class="atlas-tip">${escapeHtml(atlas.tip)}</div>` : ""}
            </div>`
          : ""
      }
      ${
        state.tipsLoading
          ? `<div class="box"><div style="display:flex;align-items:center;gap:6px;"><span class="spinner"></span><span class="muted">正在生成记忆技巧…</span></div></div>`
          : state.tipsError
            ? `<div class="box"><span style="color:#c2410c;font-size:11.5px;">${escapeHtml(state.tipsError)}</span></div>`
            : state.tips?.ok
              ? `<div class="box">
                  <div class="badge-row">
                    <span class="badge">记忆技巧</span>
                    ${state.tips.cefr ? `<span class="badge blue">${escapeHtml(state.tips.cefr)}</span>` : ""}
                  </div>
                  ${state.tips.contextMeaning ? `<div class="tip-context">本句含义：<b>${escapeHtml(state.tips.contextMeaning)}</b></div>` : ""}
                  ${(state.tips.tips ?? [])
                    .map((tip) => `<div class="tip-item"><div><span class="badge neutral">${escapeHtml(tip.kind)}</span> ${escapeHtml(tip.content)}</div></div>`)
                    .join("")}
                </div>`
              : ""
      }
      ${
        contexts.length > 0
          ? `<button type="button" class="ctx-toggle" data-act="toggle-contexts" aria-expanded="${Boolean(state.contextsOpen)}">
              <span>已收例句（${contexts.length} 条）</span>
              <span>${state.contextsOpen ? "收起" : "展开"}</span>
            </button>
            ${
              state.contextsOpen
                ? `<div class="ctx-list">${contexts
                    .slice(0, 5)
                    .map(
                      (c) => `<div class="ctx-item">
                        <div class="ctx-meta"><span class="badge neutral">${escapeHtml(sourceKindBadge(c.sourceKind))}</span><span>${escapeHtml(c.episodeTitle || c.showTitle || "")}</span></div>
                        <div>${escapeHtml(c.sentence)}</div>
                        ${c.sentenceZh ? `<div class="muted">${escapeHtml(c.sentenceZh)}</div>` : ""}
                        ${c.thumbnail ? `<img class="ctx-thumb" src="${c.thumbnail}" alt="视频帧" />` : ""}
                      </div>`,
                    )
                    .join("")}</div>`
                : ""
            }`
          : ""
      }
      ${
        state.analyzing
          ? `<div class="box"><div style="display:flex;align-items:center;gap:6px;"><span class="spinner"></span><span class="muted">正在拆解长难句结构…</span></div></div>`
          : state.analysisError
            ? `<div class="box"><span style="color:#c2410c;font-size:11.5px;">${escapeHtml(state.analysisError)}</span></div>`
            : state.analysis
              ? `<div class="box">
                  <span class="badge">长难句主干</span>
                  <div style="font-weight:600;font-size:12.5px;">${escapeHtml(state.analysis.trunk || "")}</div>
                  ${state.analysis.trunkZh ? `<div class="muted">${escapeHtml(state.analysis.trunkZh)}</div>` : ""}
                  ${
                    state.analysis.chunks?.length
                      ? `<div class="chips">${state.analysis.chunks
                          .slice(0, 8)
                          .map((c) => `<span class="chip ${c.isTrunk ? "trunk" : ""}"><b>${escapeHtml(c.text)}</b> · ${escapeHtml(c.role)}</span>`)
                          .join("")}</div>`
                      : ""
                  }
                  ${state.analysis.summary ? `<div class="muted" style="margin-top:2px;">${escapeHtml(state.analysis.summary)}</div>` : ""}
                </div>`
              : ""
      }
    </div>
    <div class="foot">
      ${
        opts.onAskSelection
          ? `<div class="followup-bar">
              <input type="text" class="followup-input" data-role="quick-followup" aria-label="快速追问" placeholder="${isTerm ? "追问这个词，Enter 打开侧栏…" : "快速追问，Enter 打开侧栏…"}" value="${escapeHtml(state.followupDraft ?? "")}" />
              <button type="button" class="followup-send ${(state.followupDraft ?? "").trim() ? "has-text" : ""}" data-act="followup-send" aria-label="打开侧边栏追问"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg></button>
            </div>`
          : ""
      }
      <div class="foot-row">
        <div class="foot-group">
          ${
            !isTerm && data?.ok && !state.saved
              ? `<div class="hl-bar" role="group" aria-label="高亮颜色">${(
                  [
                    ["amber", "#fbbf24", "琥珀"],
                    ["green", "#4ade80", "青绿"],
                    ["blue", "#60a5fa", "浅蓝"],
                    ["pink", "#f472b6", "粉红"],
                  ] as const
                )
                  .map(
                    ([c, hex, lbl]) =>
                      `<button type="button" class="hl-dot ${(state.hlColor ?? "amber") === c ? "active" : ""}" data-hl-color="${c}" style="background:${hex};" aria-label="${lbl}高亮"></button>`,
                  )
                  .join("")}</div>`
              : ""
          }
          ${
            isTerm && !state.tips?.ok && hasLookupOk
              ? `<button type="button" class="btn-ghost" data-act="word-tips" ${state.tipsLoading ? "disabled" : ""}>${state.tipsLoading ? "生成中…" : "记忆技巧"}</button>`
              : ""
          }
          ${
            isAnalyzableSentence(opts.text) && !state.analysis && hasLookupOk
              ? `<button type="button" class="btn-ghost" data-act="analyze" ${state.analyzing ? "disabled" : ""}>${state.analyzing ? "拆解中…" : "析句"}</button>`
              : ""
          }
          ${
            isTerm && !vocab && hasLookupOk
              ? `<button type="button" class="btn-ghost" data-act="known">已认识</button>`
              : ""
          }
        </div>
        <div class="foot-group">
          ${
            state.statusText && !state.savedHighlight
              ? `<span class="muted" style="color:${state.statusTone === "err" ? "#c2410c" : "#15803d"};font-weight:600;">${escapeHtml(state.statusText)}</span>`
              : ""
          }
          ${
            isTerm
              ? `<button type="button" class="btn-pri${state.saved ? " is-done" : ""}" data-act="save-vocab" ${anySlotLoading || !hasLookupOk || missingWord || state.savingVocab || state.saved ? "disabled" : ""}>${state.savingVocab ? "保存中…" : state.saved ? (vocab ? "✓ 已存例句" : "✓ 已收藏") : vocab ? "存入例句" : "收藏生词"}</button>`
              : state.saved
                ? `<button type="button" class="btn-pri" data-act="continue">继续阅读</button>`
                : `<button type="button" class="btn-pri" data-act="save-quote" ${anySlotLoading || (!isMulti && (!data || data.offline)) || state.savingHighlight ? "disabled" : ""}>${state.savingHighlight ? "保存中…" : mainTranslation ? "高亮保存" : "保存原文"}</button>`
          }
        </div>
      </div>
    </div>
  `;

  return { html, atlas, isTerm, title, mainTranslation, vocab };
}

export const SELECTION_POPOVER_CSS = `
      :host { all: initial; }
      * { box-sizing: border-box; font-family: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif; }
      button:focus-visible, input:focus-visible, textarea:focus-visible {
        outline: 2px solid #e96f1a;
        outline-offset: 2px;
      }
      .pill {
        pointer-events: auto;
        position: fixed;
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 3px;
        border-radius: 999px;
        border: 1px solid rgba(36, 31, 26, 0.14);
        background: #fffdf9;
        color: #241f1a;
        box-shadow: 0 8px 24px rgba(24, 18, 12, 0.14), 0 1px 3px rgba(24, 18, 12, 0.06);
      }
      .pill-btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 26px;
        padding: 0 10px;
        border: none;
        border-radius: 999px;
        background: transparent;
        color: inherit;
        font-size: 12px;
        font-weight: 600;
        line-height: 1;
        white-space: nowrap;
        cursor: pointer;
        transition: background-color 0.12s ease, color 0.12s ease;
      }
      .pill-btn svg { flex-shrink: 0; opacity: 0.84; }
      .pill-btn:hover { background: rgba(233, 111, 26, 0.1); color: #b54e0b; }
      .pill-btn:active { opacity: 0.75; }
      .pill-btn[data-pill-act="highlight"] svg { color: #d97706; opacity: 1; }
      .pill-btn[data-pill-act="ask"] svg { color: #e96f1a; opacity: 1; }
      .pill-sep {
        width: 1px;
        height: 14px;
        background: rgba(36, 31, 26, 0.12);
        flex-shrink: 0;
      }
      .pill [hidden] { display: none !important; }
      .pill.hl-dock {
        flex-direction: column;
        align-items: stretch;
        gap: 7px;
        border-radius: 14px;
        border: 1px solid rgba(36, 31, 26, 0.08);
        padding: 6px 8px 8px;
        min-width: 240px;
        max-width: min(360px, calc(100vw - 16px));
        box-shadow: 0 10px 28px rgba(24, 18, 12, 0.11), 0 1px 3px rgba(24, 18, 12, 0.05);
      }
      .hl-dock-row {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        min-height: 26px;
      }
      .hl-dock-status {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 0 8px 0 6px;
        font-size: 12px;
        font-weight: 600;
        color: #15803d;
        white-space: nowrap;
      }
      .hl-dock-btn {
        border: none;
        border-radius: 999px;
        background: transparent;
        color: #6d655c;
        font-family: inherit;
        font-size: 11.5px;
        font-weight: 550;
        height: 26px;
        padding: 0 8px;
        cursor: pointer;
        white-space: nowrap;
        transition: background-color 0.12s ease, color 0.12s ease, opacity 0.12s ease;
      }
      .hl-dock-btn:hover { background: rgba(36, 31, 26, 0.06); color: #241f1a; }
      .hl-dock-btn:active { opacity: 0.72; }
      .hl-dock-btn:disabled { opacity: 0.5; cursor: default; }
      .hl-dock-note {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 0 1px;
      }
      .pill-note-input {
        flex: 1;
        min-width: 224px;
        height: 30px;
        border-radius: 9px;
        border: 1px solid rgba(36, 31, 26, 0.08);
        background: rgba(36, 31, 26, 0.035);
        color: #241f1a;
        font-family: inherit;
        font-size: 12px;
        padding: 0 10px;
        outline: none;
        transition: border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease;
      }
      .pill-note-input::placeholder { color: rgba(36, 31, 26, 0.42); }
      .pill-note-input:hover {
        border-color: rgba(36, 31, 26, 0.14);
        background: rgba(36, 31, 26, 0.02);
      }
      .pill-note-input:focus {
        background: #fff;
        border-color: rgba(233, 111, 26, 0.38);
        box-shadow: 0 0 0 2.5px rgba(233, 111, 26, 0.1);
        outline: none;
      }
      .pill-note-input:focus-visible { outline: none; }
      .pill-note-save {
        flex-shrink: 0;
        height: 30px;
        padding: 0 12px;
        border: none;
        border-radius: 9px;
        background: #e96f1a;
        color: #fff;
        font-family: inherit;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
        transition: background-color 0.12s ease, opacity 0.12s ease;
      }
      .pill-note-save:hover { background: #d96414; }
      .pill-note-save:active { opacity: 0.8; }
      .pill-note-save:disabled { opacity: 0.55; cursor: default; }
      .hl-dock-msg {
        font-size: 11.5px;
        padding: 0 6px 2px;
        color: #6d655c;
      }
      .hl-dock-msg.ok { color: #15803d; }
      .hl-dock-msg.err { color: #b45309; }
      .card {
        pointer-events: auto;
        position: fixed;
        width: 380px;
        max-width: calc(100vw - 20px);
        max-height: min(580px, calc(100vh - 20px));
        display: flex;
        flex-direction: column;
        border-radius: 16px;
        border: 1px solid rgba(36, 31, 26, 0.09);
        background: #fffdf9;
        color: #241f1a;
        box-shadow: 0 18px 44px rgba(20, 15, 10, 0.16), 0 2px 8px rgba(20, 15, 10, 0.06);
        overflow: hidden;
      }
      .card.card-term {
        width: 432px;
      }
      .card:focus, .card:focus-visible { outline: none; }
      @media (prefers-color-scheme: dark) {
        .pill { background: #23201c; color: #f5f2ed; border-color: rgba(255, 255, 255, 0.14); }
        .pill-btn:hover { background: rgba(233, 111, 26, 0.2); color: #ffab6e; }
        .pill-sep { background: rgba(255, 255, 255, 0.14); }
        .hl-dock-status, .hl-dock-msg.ok { color: #4ade80; }
        .hl-dock-msg.err { color: #fbbf24; }
        .pill.hl-dock { border-color: rgba(255, 255, 255, 0.09); }
        .hl-dock-btn { color: #bfb6ac; }
        .hl-dock-btn:hover { background: rgba(255, 255, 255, 0.09); color: #fff; }
        .pill-note-input { background: rgba(255, 255, 255, 0.055); color: #f5f2ed; border-color: rgba(255, 255, 255, 0.09); }
        .pill-note-input::placeholder { color: rgba(245, 242, 237, 0.42); }
        .pill-note-input:focus { background: rgba(255, 255, 255, 0.08); border-color: rgba(233, 111, 26, 0.48); box-shadow: 0 0 0 2.5px rgba(233, 111, 26, 0.16); }
        .card { background: #1e1c19; color: #f5f2ed; border-color: rgba(255, 255, 255, 0.11); box-shadow: 0 18px 44px rgba(0, 0, 0, 0.45), 0 2px 8px rgba(0, 0, 0, 0.28); }
        .box { background: rgba(255, 255, 255, 0.05) !important; border-color: rgba(255, 255, 255, 0.09) !important; }
        .chip { background: rgba(255, 255, 255, 0.07) !important; border-color: rgba(255, 255, 255, 0.1) !important; color: #e5dfd8 !important; }
        .btn-pri.is-done { background: rgba(74, 222, 128, 0.16) !important; color: #86efac !important; border-color: rgba(74, 222, 128, 0.3) !important; opacity: 1 !important; }
        .btn-sec { background: rgba(255, 255, 255, 0.08) !important; color: #f5f2ed !important; border-color: rgba(255, 255, 255, 0.12) !important; }
        .btn-sec:hover { background: rgba(255, 255, 255, 0.14) !important; }
        .btn-ghost { color: rgba(245, 242, 237, 0.72) !important; }
        .btn-ghost:hover:not(:disabled) { background: rgba(255, 255, 255, 0.09) !important; color: #fff !important; }
        .meta-btn { color: rgba(245, 242, 237, 0.56) !important; }
        .meta-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.08) !important; color: #f5f2ed !important; }
        .meta-btn.active { background: rgba(233, 111, 26, 0.22) !important; color: #ffab6e !important; }
        .engine-menu { background: #282521 !important; border-color: rgba(255, 255, 255, 0.1) !important; }
        .engine-opt { color: #c7bfb6 !important; }
        .engine-opt:hover { background: rgba(255, 255, 255, 0.08) !important; color: #fff !important; }
        .engine-opt.active { background: rgba(255, 255, 255, 0.12) !important; color: #fff !important; }
        .engine-check { border-color: rgba(255, 255, 255, 0.25) !important; }
        .engine-check.checked { background: #e96f1a !important; border-color: #e96f1a !important; }
        .orig-strip { background: rgba(255, 255, 255, 0.05) !important; border-color: rgba(255, 255, 255, 0.09) !important; color: #e5dfd8 !important; }
        .orig-strip:hover { background: rgba(255, 255, 255, 0.08) !important; }
        .orig-tag { background: rgba(255, 255, 255, 0.1) !important; color: #d6d0c9 !important; }
        .tr-stack { background: #1e1c19 !important; border-color: rgba(255, 255, 255, 0.1) !important; }
        .tr-block + .tr-block { border-color: rgba(255, 255, 255, 0.08) !important; }
        .tr-block.is-primary { background: rgba(233, 111, 26, 0.09) !important; }
        .vocab-bar { background: rgba(255, 255, 255, 0.04) !important; border-color: rgba(255, 255, 255, 0.09) !important; }
        .vocab-bar.is-due { background: rgba(233, 111, 26, 0.12) !important; border-color: rgba(233, 111, 26, 0.28) !important; }
        .vocab-toggle { color: rgba(245, 242, 237, 0.65) !important; }
        .vocab-toggle:hover { background: rgba(255, 255, 255, 0.08) !important; color: #f5f2ed !important; }
        .atlas-meta { border-color: rgba(255, 255, 255, 0.08) !important; }
        .atlas-tip { color: rgba(245, 242, 237, 0.64) !important; }
        .audio-pill.playing, .audio-pill.loading { background: rgba(233, 111, 26, 0.18) !important; color: #ffab6e !important; border-color: rgba(233, 111, 26, 0.42) !important; }
        .tr-adopt { background: rgba(255, 255, 255, 0.08) !important; color: #e5dfd8 !important; }
        .tr-adopt:hover { background: rgba(233, 111, 26, 0.22) !important; color: #ffab6e !important; }
        .tts-bar { background: rgba(233, 111, 26, 0.14) !important; border-color: rgba(233, 111, 26, 0.3) !important; color: #f5f2ed !important; }
        .tts-bar.err { background: rgba(239, 68, 68, 0.14) !important; border-color: rgba(248, 113, 113, 0.28) !important; color: #fca5a5 !important; }
        .tts-stop { color: #ffab6e !important; }
        .icon-btn.speaking { color: #ffab6e !important; background: rgba(233, 111, 26, 0.22) !important; }
        .followup-bar { background: rgba(255, 255, 255, 0.05) !important; border-color: rgba(255, 255, 255, 0.12) !important; }
        .followup-bar:focus-within { background: rgba(255, 255, 255, 0.08) !important; border-color: rgba(233, 111, 26, 0.6) !important; }
        .followup-send { background: rgba(255, 255, 255, 0.12) !important; color: rgba(245, 242, 237, 0.8) !important; }
        .followup-send.has-text, .followup-send:hover { background: #e96f1a !important; color: #fff !important; }
        .foot { border-color: rgba(255, 255, 255, 0.07) !important; }
        .fsrs-btn { background: rgba(255, 255, 255, 0.06) !important; color: #e5dfd8 !important; border-color: rgba(255, 255, 255, 0.12) !important; }
        .fsrs-btn:hover:not(:disabled) { background: rgba(233, 111, 26, 0.18) !important; color: #ffab6e !important; border-color: rgba(255, 171, 110, 0.42) !important; }
        .audio-pill { background: rgba(255, 255, 255, 0.08) !important; color: #efeae4 !important; border-color: rgba(255, 255, 255, 0.12) !important; }
        .ctx-item { background: rgba(255, 255, 255, 0.04) !important; border-color: rgba(255, 255, 255, 0.08) !important; }
        .hl-note-input { background: rgba(255, 255, 255, 0.06) !important; color: #f5f2ed !important; border-color: rgba(255, 255, 255, 0.09) !important; }
        .hl-note-input:focus { background: rgba(255, 255, 255, 0.09) !important; border-color: rgba(233, 111, 26, 0.48) !important; box-shadow: 0 0 0 2.5px rgba(233, 111, 26, 0.16) !important; }
        .hl-dot.active { border-color: #1e1c19 !important; box-shadow: 0 0 0 1.5px rgba(245, 242, 237, 0.72) !important; }
        .head-grip { color: rgba(245, 242, 237, 0.35) !important; }
        .icon-btn.pinned { color: #ffab6e !important; background: rgba(233, 111, 26, 0.22) !important; }
      }
      .head {
        position: relative;
        display: flex; flex-direction: column; gap: 4px;
        padding: 13px 15px 4px;
        cursor: grab; user-select: none;
      }
      .card.dragging .head { cursor: grabbing; }
      .head-grip {
        position: absolute; top: 3px; left: 50%; transform: translateX(-50%);
        opacity: 0; pointer-events: none; color: rgba(36, 31, 26, 0.35);
        transition: opacity 0.15s ease;
      }
      .head:hover .head-grip, .card.dragging .head-grip { opacity: 1; }
      .head-actions { display: inline-flex; align-items: center; gap: 2px; flex-shrink: 0; }
      .icon-btn.pinned, .icon-btn.speaking, .icon-btn.active { opacity: 1; color: #e96f1a; background: rgba(233, 111, 26, 0.12); }
      .font-btn {
        position: relative; width: 26px; font-size: 11.5px; font-weight: 700; letter-spacing: -0.02em;
      }
      .font-btn[data-tip]::after {
        content: attr(data-tip);
        position: absolute; top: calc(100% + 5px); right: 0;
        padding: 3px 7px; border-radius: 6px;
        background: #241f1a; color: #fffdf9;
        font-size: 10.5px; font-weight: 500; line-height: 1.3; letter-spacing: 0;
        white-space: nowrap; pointer-events: none;
        opacity: 0; transition: opacity 0.12s ease; z-index: 20;
      }
      .font-btn[data-tip]:hover::after, .font-btn[data-tip]:focus-visible::after { opacity: 1; }
      @media (prefers-color-scheme: dark) {
        .font-btn[data-tip]::after { background: #f5f2ed; color: #1e1c19; }
        .icon-btn.active { color: #ffab6e !important; background: rgba(233, 111, 26, 0.22) !important; }
      }
      .head-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .head-sub { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .title-row { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; flex-wrap: wrap; }
      .term { font-size: calc(18.5px * var(--pop-fs, 1)); font-weight: 700; word-break: break-word; letter-spacing: -0.015em; }
      .ipa-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
      .ipa { font-size: calc(12px * var(--pop-fs, 1)); font-family: ui-monospace, SFMono-Regular, monospace; opacity: 0.68; white-space: nowrap; }
      .audio-pill {
        border: 1px solid rgba(36, 31, 26, 0.12); background: #fff; color: #3d352e;
        border-radius: 999px; height: 24px; padding: 0 8px; font-size: calc(11.5px * var(--pop-fs, 1)); font-weight: 600; cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center; gap: 3.5px;
        transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
      }
      .audio-pill:hover { background: rgba(36, 31, 26, 0.05); border-color: rgba(36, 31, 26, 0.22); }
      .audio-pill:active { opacity: 0.78; }
      .audio-pill.loading { background: rgba(233, 111, 26, 0.09); border-color: rgba(233, 111, 26, 0.3); color: #b54e0b; }
      .audio-pill.loading .aud-spk { animation: pop-aud-pulse 0.9s ease-in-out infinite; }
      .audio-pill.playing { background: rgba(233, 111, 26, 0.11); border-color: rgba(233, 111, 26, 0.42); color: #b54e0b; }
      .audio-pill:disabled { opacity: 0.55; cursor: default; }
      .aud-ico {
        width: 11px; height: 11px; flex-shrink: 0;
        display: inline-flex; align-items: center; justify-content: center;
      }
      .aud-spk { display: inline-flex; align-items: center; justify-content: center; }
      .audio-pill.playing .aud-spk { display: none; }
      .aud-eq {
        display: none; align-items: flex-end; justify-content: center;
        gap: 1.5px; width: 11px; height: 10px;
      }
      .audio-pill.playing .aud-eq { display: inline-flex; }
      .aud-eq span {
        width: 2px; height: 100%; border-radius: 999px;
        background: currentColor; transform-origin: center bottom;
        animation: pop-eq-bar 0.85s ease-in-out infinite;
      }
      .aud-eq span:nth-child(1) { animation-delay: 0s; }
      .aud-eq span:nth-child(2) { animation-delay: 0.18s; }
      .aud-eq span:nth-child(3) { animation-delay: 0.36s; }
      @keyframes pop-eq-bar {
        0%, 100% { transform: scaleY(0.28); }
        50% { transform: scaleY(0.96); }
      }
      @keyframes pop-aud-pulse {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.35; }
      }
      @media (prefers-reduced-motion: reduce) {
        .audio-pill.loading .aud-spk, .aud-eq span { animation: none; }
        .aud-eq span:nth-child(1) { transform: scaleY(0.55); }
        .aud-eq span:nth-child(2) { transform: scaleY(0.95); }
        .aud-eq span:nth-child(3) { transform: scaleY(0.65); }
      }
      .icon-btn {
        border: none; background: transparent; color: inherit; opacity: 0.6; cursor: pointer;
        width: 24px; height: 24px; border-radius: 6px; display: inline-flex; align-items: center; justify-content: center;
        flex-shrink: 0; transition: background-color 0.12s ease, opacity 0.12s ease;
      }
      .icon-btn:hover { opacity: 1; background: rgba(36, 31, 26, 0.06); }
      .icon-btn:active { opacity: 0.72; }
      .tr-meta {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        margin-top: 2px;
      }
      .tr-meta-left { display: inline-flex; align-items: center; gap: 2px; min-width: 0; }
      .meta-btn {
        height: 24px; padding: 0 6px; border: none; border-radius: 7px;
        background: transparent; color: rgba(36, 31, 26, 0.56);
        font-size: 11.5px; font-weight: 500; cursor: pointer;
        display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
        transition: background-color 0.12s ease, color 0.12s ease;
      }
      .meta-btn.icon-only { width: 24px; padding: 0; justify-content: center; }
      .meta-btn:hover:not(:disabled) { background: rgba(36, 31, 26, 0.06); color: #241f1a; }
      .meta-btn:active:not(:disabled) { opacity: 0.72; }
      .meta-btn.active { background: rgba(233, 111, 26, 0.1); color: #b54e0b; }
      .meta-btn:disabled { opacity: 0.45; cursor: default; }
      .engine-menu {
        margin-top: 2px; padding: 6px; border-radius: 11px;
        background: #faf6f0; border: 1px solid rgba(36, 31, 26, 0.09);
        display: flex; flex-direction: column; gap: 5px;
      }
      .engine-menu-hint { font-size: 10.5px; opacity: 0.6; padding: 0 3px; }
      .engine-menu-grid { display: flex; flex-wrap: wrap; gap: 4px; }
      .engine-opt {
        border: 1px solid transparent; background: transparent; color: #5c534a;
        font-size: 11.5px; font-weight: 500; padding: 4px 8px; border-radius: 7px;
        display: inline-flex; align-items: center; gap: 5px;
        cursor: pointer; transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
      }
      .engine-opt:hover { background: rgba(36, 31, 26, 0.06); color: #241f1a; }
      .engine-opt.active { background: #fff; color: #241f1a; font-weight: 600; border-color: rgba(36, 31, 26, 0.08); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05); }
      .engine-opt[aria-disabled="true"] { cursor: default; }
      .engine-check {
        width: 13px; height: 13px; border-radius: 4px; flex-shrink: 0;
        border: 1.5px solid rgba(36, 31, 26, 0.25); background: transparent;
        display: inline-flex; align-items: center; justify-content: center; color: #fff;
      }
      .engine-check.checked { background: #e96f1a; border-color: #e96f1a; }
      .meta-btn.ok { color: #15803d; }
      .orig-strip {
        width: 100%; border: 1px solid rgba(36, 31, 26, 0.08); background: #f8f4ee;
        color: inherit; border-radius: 9px; padding: 5px 8px; cursor: pointer;
        display: flex; align-items: center; gap: 6px; text-align: left;
        transition: background-color 0.12s ease, border-color 0.12s ease;
      }
      .orig-strip:hover { background: #f2ece3; border-color: rgba(36, 31, 26, 0.14); }
      .orig-strip.expanded { align-items: flex-start; padding: 7px 9px; }
      .orig-tag {
        flex-shrink: 0; padding: 1px 5px; border-radius: 4px;
        background: rgba(36, 31, 26, 0.08); color: #5c534a;
        font-size: 10px; font-weight: 600; line-height: 1.4;
      }
      .orig-preview {
        flex: 1; min-width: 0; font-size: 11.8px; line-height: 1.48; opacity: 0.78;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .orig-strip.expanded .orig-preview { white-space: pre-wrap; overflow: visible; word-break: break-word; opacity: 0.88; }
      .orig-chevron { flex-shrink: 0; opacity: 0.5; margin-top: 2px; transition: transform 0.15s ease; }
      .orig-strip.expanded .orig-chevron { transform: rotate(180deg); }
      .tr-stack {
        display: flex; flex-direction: column;
        border-radius: 11px; border: 1px solid rgba(36, 31, 26, 0.09);
        background: #fffdf9; overflow: hidden;
      }
      .tr-block {
        padding: 9px 11px; background: transparent; border: none;
        display: flex; flex-direction: column; gap: 4px;
      }
      .tr-block + .tr-block { border-top: 1px solid rgba(36, 31, 26, 0.07); }
      .tr-block.is-primary { background: rgba(233, 111, 26, 0.045); }
      .instant-dict { display: flex; flex-direction: column; gap: 5px; padding: 2px 0; }
      .instant-meta { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; opacity: 0.6; }
      .dict-inline { display: flex; flex-direction: column; gap: 3px; }
      .dict-meaning { font-size: calc(14px * var(--pop-fs, 1)); line-height: 1.6; }
      .atlas-meta {
        display: flex; flex-direction: column; gap: 9px;
        padding-top: 9px; border-top: 1px solid rgba(36, 31, 26, 0.07);
      }
      .atlas-sec-lbl { font-size: calc(11.5px * var(--pop-fs, 1)); font-weight: 600; opacity: 0.58; }
      .coll-list { display: flex; flex-direction: column; gap: 5px; }
      .coll-row { display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px 10px; font-size: calc(13.5px * var(--pop-fs, 1)); line-height: 1.54; }
      .coll-en { font-weight: 600; color: inherit; }
      .coll-zh { font-size: calc(13px * var(--pop-fs, 1)); opacity: 0.72; }
      .atlas-tip { font-size: calc(13px * var(--pop-fs, 1)); line-height: 1.58; color: rgba(36, 31, 26, 0.72); }
      .tr-block-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .tr-block-title { display: inline-flex; align-items: center; gap: 5px; min-width: 0; }
      .tr-block-acts { display: inline-flex; align-items: center; gap: 1px; flex-shrink: 0; }
      .tr-picked { font-size: 10px; font-weight: 600; color: #b54e0b; }
      .tr-adopt {
        border: none; background: rgba(36, 31, 26, 0.06); color: #5c534a;
        border-radius: 5px; padding: 1px 6px; font-size: 10px; font-weight: 600; cursor: pointer;
        transition: background-color 0.12s ease, color 0.12s ease;
      }
      .tr-adopt:hover { background: rgba(233, 111, 26, 0.12); color: #b54e0b; }
      .tr-block-body { font-size: calc(14px * var(--pop-fs, 1)); line-height: 1.6; }
      .tr-block-text { font-size: calc(14px * var(--pop-fs, 1)); line-height: 1.6; color: inherit; opacity: 0.92; }
      .tr-loading { display: flex; align-items: center; gap: 6px; font-size: 12px; }
      .tr-err { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11.8px; color: #c2410c; }
      .tts-bar {
        display: flex; align-items: center; gap: 7px;
        padding: 6px 9px; border-radius: 9px;
        background: rgba(233, 111, 26, 0.08); border: 1px solid rgba(233, 111, 26, 0.2);
        font-size: 11.5px; color: #7c3508;
      }
      .tts-bar.err { background: rgba(220, 38, 38, 0.08); border-color: rgba(220, 38, 38, 0.22); color: #b91c1c; }
      .tts-btn {
        width: 20px; height: 20px; border: none; border-radius: 999px;
        background: #e96f1a; color: #fff; cursor: pointer; flex-shrink: 0;
        display: inline-flex; align-items: center; justify-content: center;
      }
      .tts-btn:active { opacity: 0.8; }
      .tts-label { white-space: nowrap; font-weight: 500; }
      .tts-progress { flex: 1; min-width: 28px; height: 3px; border-radius: 999px; background: rgba(233, 111, 26, 0.2); overflow: hidden; }
      .tts-progress i { display: block; height: 100%; background: #e96f1a; border-radius: 999px; transition: width 0.16s ease; }
      .tts-stop {
        margin-left: auto; border: none; background: transparent; color: #b54e0b;
        font-size: 11px; font-weight: 600; cursor: pointer; padding: 1px 4px; border-radius: 5px;
      }
      .tts-stop:hover { background: rgba(233, 111, 26, 0.12); }
      .head, .foot { flex-shrink: 0; }
      .body { min-height: 0; padding: 10px 16px 12px; overflow-y: auto; overflow-wrap: anywhere; display: flex; flex-direction: column; gap: 9px; font-size: calc(13.5px * var(--pop-fs, 1)); line-height: 1.6; }
      .body:focus-visible { outline: 2px solid #e96f1a; outline-offset: -2px; }
      .body > * { flex-shrink: 0; }
      .vocab-bar {
        display: flex; flex-direction: column; gap: 6px;
        padding: 7px 10px; border-radius: 10px;
        background: rgba(36, 31, 26, 0.035); border: 1px solid rgba(36, 31, 26, 0.08);
        font-size: 11.5px;
      }
      .vocab-bar.is-due { background: rgba(233, 111, 26, 0.075); border-color: rgba(233, 111, 26, 0.22); }
      .vocab-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .vocab-label { color: inherit; opacity: 0.78; font-weight: 500; font-size: 11.5px; }
      .vocab-bar.is-due .vocab-label { color: #b54e0b; opacity: 1; font-weight: 600; }
      .vocab-toggle {
        border: none; background: transparent; color: rgba(36, 31, 26, 0.62);
        font-size: 11px; font-weight: 500; cursor: pointer; padding: 2px 6px; border-radius: 6px;
        display: inline-flex; align-items: center; gap: 3px;
        transition: background-color 0.12s ease, color 0.12s ease;
      }
      .vocab-toggle:hover { background: rgba(36, 31, 26, 0.06); color: #241f1a; }
      .vocab-toggle[aria-expanded="true"] .orig-chevron { transform: rotate(180deg); }
      .vocab-done { font-size: 11px; color: #15803d; font-weight: 600; }
      .sense-row { display: flex; gap: 10px; align-items: flex-start; }
      .atlas-img {
        width: 74px; height: 74px; border-radius: 10px; object-fit: cover; flex-shrink: 0;
        border: 1px solid rgba(36, 31, 26, 0.1); background: #f3ede4;
      }
      .box {
        padding: 10px 12px; border-radius: 10px; background: #f8f4ee; border: 1px solid rgba(36, 31, 26, 0.07);
        display: flex; flex-direction: column; gap: 7px;
      }
      .compare-head, .saved-choice { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .compare-head .badge { align-self: center; }
      .saved-choice span { flex:1 1 120px; min-width:0; overflow-wrap:anywhere; }
      .badge-row { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
      .badge {
        display: inline-block; padding: 1.5px 6.5px; border-radius: 5px; font-size: calc(11px * var(--pop-fs, 1)); font-weight: 600;
        background: rgba(233, 111, 26, 0.14); color: #b54e0b; align-self: flex-start;
      }
      .badge.neutral { background: rgba(36, 31, 26, 0.07); color: inherit; opacity: 0.85; }
      .badge.blue { background: rgba(37, 99, 235, 0.12); color: #1d4ed8; }
      .main-tr { font-size: calc(16px * var(--pop-fs, 1)); line-height: 1.64; font-weight: 500; letter-spacing: -0.005em; }
      .muted { opacity: 0.68; font-size: calc(12.5px * var(--pop-fs, 1)); }
      .orig-text { font-size: calc(13px * var(--pop-fs, 1)); line-height: 1.55; opacity: 0.82; }
      .chips { display: flex; flex-wrap: wrap; gap: 5px; }
      .chip {
        padding: 3px 8px; border-radius: 6px; font-size: calc(12px * var(--pop-fs, 1));
        background: rgba(36, 31, 26, 0.05); border: 1px solid rgba(36, 31, 26, 0.08);
      }
      .chip.trunk { background: rgba(245, 158, 11, 0.16); border-color: rgba(217, 119, 6, 0.35); }
      .chip.mono { font-family: ui-monospace, SFMono-Regular, monospace; font-size: calc(12px * var(--pop-fs, 1)); }
      .ctx-toggle {
        border: 1px solid rgba(36, 31, 26, 0.1); background: transparent; color: inherit;
        border-radius: 9px; padding: 5px 10px; font-size: 11.5px; font-weight: 600;
        display: flex; align-items: center; justify-content: space-between; cursor: pointer;
      }
      .ctx-toggle:hover { background: rgba(36, 31, 26, 0.05); }
      .ctx-list { display: flex; flex-direction: column; gap: 6px; }
      .ctx-item {
        padding: 7px 9px; border-radius: 9px; background: #faf7f2;
        border: 1px solid rgba(36, 31, 26, 0.07); display: flex; flex-direction: column; gap: 3px;
        font-size: calc(12.5px * var(--pop-fs, 1));
      }
      .ctx-meta { display: flex; align-items: center; gap: 5px; font-size: calc(10.5px * var(--pop-fs, 1)); opacity: 0.72; }
      .ctx-thumb {
        margin-top: 4px; width: 136px; height: 76px; border-radius: 6px; object-fit: cover;
        border: 1px solid rgba(36, 31, 26, 0.1);
      }
      .tip-context { font-size: calc(13.5px * var(--pop-fs, 1)); line-height: 1.58; }
      .tip-item { display: flex; flex-direction: column; gap: 3px; font-size: calc(13.5px * var(--pop-fs, 1)); line-height: 1.62; }
      .saved-banner {
        display: flex; flex-direction: column; gap: 6px;
        padding: 8px 10px; border-radius: 10px;
        background: rgba(21, 128, 61, 0.09); border: 1px solid rgba(21, 128, 61, 0.24);
        font-size: 11.5px;
      }
      .saved-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; color: #15803d; font-weight: 600; }
      .saved-head button { min-height: 22px; font-size: 11px; }
      @media (prefers-color-scheme: dark) {
        .saved-head { color: #85d9a5; }
      }
      .foot {
        display: flex; flex-direction: column; gap: 8px;
        padding: 8px 14px 12px; border-top: 1px solid rgba(36, 31, 26, 0.06);
      }
      .followup-bar {
        display: flex; align-items: center; gap: 6px;
        padding: 4px 5px 4px 11px; border-radius: 11px;
        border: 1px solid rgba(36, 31, 26, 0.11); background: #faf7f2;
        transition: border-color 0.12s ease, background-color 0.12s ease;
      }
      .followup-bar:focus-within { border-color: rgba(233, 111, 26, 0.55); background: #fff; }
      .followup-input {
        flex: 1; min-width: 0; border: none; outline: none; background: transparent;
        color: inherit; font-size: 12px; line-height: 1.4; padding: 2px 0;
      }
      .followup-input:focus-visible { outline: none; }
      .followup-input::placeholder { color: rgba(36, 31, 26, 0.42); }
      @media (prefers-color-scheme: dark) {
        .followup-input::placeholder { color: rgba(245, 242, 237, 0.4); }
      }
      .followup-send {
        width: 24px; height: 24px; border: none; border-radius: 8px;
        background: rgba(36, 31, 26, 0.07); color: rgba(36, 31, 26, 0.68);
        display: inline-flex; align-items: center; justify-content: center;
        cursor: pointer; flex-shrink: 0;
        transition: background-color 0.12s ease, color 0.12s ease;
      }
      .followup-send.has-text, .followup-send:hover { background: #e96f1a; color: #fff; }
      .followup-send:active { opacity: 0.82; }
      .foot-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
      .foot-group { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
      .btn-pri, .btn-sec, .btn-ghost {
        border-radius: 8px; padding: 5px 10px; font-size: 11.5px; font-weight: 600; cursor: pointer;
        border: 1px solid transparent; transition: opacity 0.12s ease, background-color 0.12s ease, color 0.12s ease;
        display: inline-flex; align-items: center; gap: 4px;
      }
      .btn-pri { background: #e96f1a; color: #fff; }
      .btn-pri:hover { background: #d56213; }
      .btn-pri:active { opacity: 0.82; }
      .btn-pri:disabled { opacity: 0.55; cursor: default; }
      .btn-pri.is-done { background: rgba(21, 128, 61, 0.12); color: #15803d; border-color: rgba(21, 128, 61, 0.25); opacity: 1; }
      .btn-sec { background: #f2ede6; color: #2d2721; border-color: rgba(36, 31, 26, 0.1); }
      .btn-sec:hover { background: #e8e1d7; }
      .btn-sec:active { opacity: 0.78; }
      .btn-sec:disabled { opacity: 0.55; cursor: default; }
      .btn-ghost {
        background: transparent; color: rgba(36, 31, 26, 0.72); font-weight: 500; padding: 5px 8px;
      }
      .btn-ghost:hover:not(:disabled) { background: rgba(36, 31, 26, 0.06); color: #241f1a; }
      .btn-ghost:active:not(:disabled) { opacity: 0.75; }
      .btn-ghost:disabled { opacity: 0.45; cursor: default; }
      .fsrs-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; width: 100%; }
      .fsrs-btn {
        border: 1px solid rgba(36, 31, 26, 0.11); background: #fff; color: #3a322b;
        border-radius: 7px; padding: 5px 2px; font-size: 11.5px; font-weight: 500; cursor: pointer;
        transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
      }
      .fsrs-btn:hover:not(:disabled) { background: rgba(233, 111, 26, 0.09); border-color: rgba(233, 111, 26, 0.35); color: #b54e0b; }
      .fsrs-btn:active:not(:disabled) { opacity: 0.78; }
      .fsrs-btn:disabled { opacity: 0.55; cursor: default; }
      .foot .hl-bar { width: auto; }
      .hl-bar { display: flex; align-items: center; gap: 6px; width: 100%; }
      .hl-dot {
        width: 16px; height: 16px; border-radius: 999px; border: 1.5px solid rgba(36, 31, 26, 0.08); cursor: pointer; padding: 0;
        flex-shrink: 0; transition: box-shadow 0.12s ease, border-color 0.12s ease;
      }
      .hl-dot.active { border-color: #fffdf9; box-shadow: 0 0 0 1.5px rgba(36, 31, 26, 0.45); }
      .hl-note-input {
        flex: 1; min-width: 0; border-radius: 8px; border: 1px solid rgba(36, 31, 26, 0.08);
        background: rgba(36, 31, 26, 0.03); color: inherit; padding: 5px 9px; font-size: 11.5px;
        outline: none; transition: border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease;
      }
      .hl-note-input:focus {
        background: #fff; border-color: rgba(233, 111, 26, 0.38);
        box-shadow: 0 0 0 2.5px rgba(233, 111, 26, 0.1); outline: none;
      }
      .hl-note-input:focus-visible { outline: none; }
      .spinner {
        display: inline-block; width: 11px; height: 11px; border-radius: 999px;
        border: 2px solid rgba(233, 111, 26, 0.25); border-top-color: #e96f1a;
        animation: spin 0.7s linear infinite; vertical-align: -1px;
      }
      @keyframes spin { to { transform: rotate(360deg); } }
    `;
