/**
 * [INPUT]: 选区卡状态、查询响应和当前引擎。
 * [OUTPUT]: 非单词选区提供本机朗读。区分选用译文、对比结果和已存译文。按回执显示保存状态和练习入口。重绘后保持输入框可见。
 * [POS]: 展示查词与笔记状态。快捷键和桥接写入由控制器负责。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { practiceButton } from "./highlightPractice.ts";
import type { TranslatedSelection } from "./selectionAnchor.ts";
import { SELECTION_ENGINE_LABELS, type SelectionEngineChoice } from "./selectionEngineChoice.ts";
import { currentTranslation, isAnalyzableSentence, isShortEnglishTerm, lookupTextResult, type CardUiState, type PopoverOpenOptions } from "./selectionPopoverModel.ts";
import type { LookupResponse } from "./types.ts";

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
        ${practiceButton(state.savedHighlight, "audio-pill")}
      </div>
    </div>
    ${state.practiceMessage ? `<span role="status">${escapeHtml(state.practiceMessage)}</span>` : ""}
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
  const title = data?.dict?.lemma || data?.lemma || atlas?.word || (isTerm ? opts.text : "语境释义");
  const ipa = data?.dict?.ipa || data?.phonetic || atlas?.us || atlas?.uk || "";
  const engines = Object.entries(SELECTION_ENGINE_LABELS);
  const { current: engine, defaultEngine, saving, message } = engineChoice;
  const mainTranslation = lookupTextResult(data);
  const compareTranslation = lookupTextResult(state.compareResult);
  const sameTranslation = Boolean(compareTranslation && mainTranslation === compareTranslation);
  const canSwap = !isTerm && !state.loading && !state.compareLoading && !sameTranslation
    && Boolean(mainTranslation && compareTranslation && state.compareEngine);
  const missingWord = data?.errorCode === "dictionary_miss"
    || (isTerm && data?.engine === "offline" && !mainTranslation && !data?.dict?.meaning);
  const noTranslation = !isTerm && !mainTranslation;
  const vocab = data?.vocab;
  const contexts = vocab?.contexts ?? [];
  const hasAtlasAudio = Boolean(atlas?.id && (atlas.hasUk || atlas.hasUs));

  const html = `
    <div class="head">
      <div class="head-top">
        <div class="title-row">
          <span class="term">${escapeHtml(title)}</span>
          ${atlas?.cefr ? `<span class="badge blue">${escapeHtml(atlas.cefr)}</span>` : ""}
          ${atlas?.topicZh ? `<span class="badge neutral">${escapeHtml(atlas.topicZh)}</span>` : ""}
          ${
            !hasAtlasAudio || !isTerm
              ? `<button type="button" class="icon-btn" data-act="speak" aria-label="${isTerm ? "朗读发音" : "本机朗读选文"}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg></button>`
              : ""
          }
        </div>
        <button type="button" class="icon-btn" data-act="close" aria-label="关闭 (Esc)"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
      </div>
      <div class="head-sub">
        <div class="ipa-row">
          ${ipa ? `<span class="ipa">/${escapeHtml(ipa.replace(/^\/|\/$/g, ""))}/</span>` : ""}
          ${
            atlas?.id && atlas.hasUk
              ? `<button type="button" class="audio-pill" data-atlas-audio="uk" aria-label="英式发音" ${state.audioPlaying === "uk" ? "disabled" : ""}>${state.audioPlaying === "uk" ? "…" : "英"}</button>`
              : ""
          }
          ${
            atlas?.id && atlas.hasUs
              ? `<button type="button" class="audio-pill" data-atlas-audio="us" aria-label="美式发音" ${state.audioPlaying === "us" ? "disabled" : ""}>${state.audioPlaying === "us" ? "…" : "美"}</button>`
              : ""
          }
        </div>
        <div class="seg" role="group" aria-label="本次翻译引擎">
          <span class="engine-current" aria-hidden="true">本次</span>
          ${engines
            .map(
              ([id, lbl]) =>
                `<button type="button" data-engine="${id}" aria-pressed="${engine === id}" class="${engine === id ? "active" : ""}">${lbl}</button>`,
            )
            .join("")}
          <button type="button" data-act="compare" ${state.loading ? "disabled" : ""} aria-expanded="${Boolean(state.compareOpen)}" class="${state.compareOpen ? "active" : ""}">对比</button>
        </div>
      </div>
      <div class="engine-default" role="group" aria-label="后续划词">
        <span role="status">
          划词默认 · ${defaultEngine ? SELECTION_ENGINE_LABELS[defaultEngine] : "跟随网页"}
          ${saving ? " · 保存中…" : message ? ` · ${escapeHtml(message)}` : ""}
        </span>
        <div>
          <button type="button" data-act="save-default-engine" aria-disabled="${saving || engine === defaultEngine}">设为默认</button>
          <button type="button" data-act="follow-page-engine" aria-disabled="${saving || defaultEngine === null}">跟随网页</button>
        </div>
      </div>
    </div>
    <div class="body" data-role="card-body" tabindex="-1" role="region" aria-label="卡片内容">
      ${
        vocab
          ? `<div class="vocab-bar">
              <span class="vocab-label">${vocab.due ? "今日待复习 · " : "已在生词本 · "}遇到 ${vocab.contextsCount || 1} 次</span>
              <div class="fam" role="group" aria-label="熟悉度">
                ${[1, 2, 3, 4, 5]
                  .map(
                    (lv) =>
                      `<button type="button" data-fam="${lv}" class="${(vocab.familiarity || vocab.mastery) === lv ? "active" : ""}">${lv}</button>`,
                  )
                  .join("")}
              </div>
              <div class="fsrs-row" role="group" aria-label="复习评分">
                <button type="button" class="fsrs-btn g1" data-rate="1">重来</button>
                <button type="button" class="fsrs-btn g2" data-rate="2">困难</button>
                <button type="button" class="fsrs-btn g3" data-rate="3">良好</button>
                <button type="button" class="fsrs-btn g4" data-rate="4">简单</button>
              </div>
              ${state.fsrsLabel ? `<span class="muted" style="color:#15803d;font-weight:600;">${escapeHtml(state.fsrsLabel)}</span>` : ""}
            </div>`
          : ""
      }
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
          ? `<div class="box"><span class="badge neutral">原文</span><div class="orig-text">${escapeHtml(opts.text)}</div></div>`
          : ""
      }
      ${
        state.loading
          ? `<div style="display:flex;align-items:center;gap:8px;padding:6px 0;"><span class="spinner"></span><span class="muted">正在查询语境释义…</span></div>`
          : !data?.ok || missingWord || noTranslation
            ? `<div class="box">
                <span style="color:#c2410c;font-size:12px;">${escapeHtml(missingWord
                  ? "离线词典未找到这个词"
                  : data?.error || (data?.offline ? "无法连接 Sip，请确认客户端已打开" : "暂时没有可用译文"))}</span>
                <div style="margin-top:4px;">${data?.offline
                  ? `<button type="button" class="btn-sec" data-act="reconnect" ${state.reconnecting ? "disabled" : ""}>${state.reconnecting ? "重连中…" : "重新连接 Sip"}</button>`
                  : `<button type="button" class="btn-sec" data-act="retry-lookup">${isTerm ? "重试查词" : "重试翻译"}</button>`}</div>
              </div>`
            : `
              <div class="sense-row">
                ${
                  atlas?.imageDataUrl
                    ? `<img class="atlas-img" src="${atlas.imageDataUrl}" alt="${escapeHtml(title)}" />`
                    : ""
                }
                <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:6px;">
                  ${
                    data.dict?.meaning
                      ? `<div class="box">
                          <span class="badge">离线词典${data.dict.tagLabel ? " · " + escapeHtml(data.dict.tagLabel) : ""}</span>
                          <div>${escapeHtml(data.dict.meaning)}</div>
                        </div>`
                      : ""
                  }
                  ${
                    mainTranslation && mainTranslation !== data.dict?.meaning
                      ? `${data.engineLabel || data.engine ? `<div class="muted">结果来源 · ${escapeHtml(data.engineLabel || data.engine || "")}</div>` : ""}
                         <div class="main-tr" aria-live="polite">${escapeHtml(mainTranslation)}</div>`
                      : !data.dict?.meaning
                        ? `<div class="main-tr" aria-live="polite">${escapeHtml(mainTranslation || "暂无结果")}</div>`
                        : ""
                  }
                </div>
              </div>
              ${data.note ? `<div class="muted">${escapeHtml(data.note)}</div>` : ""}
            `
      }
      ${state.compareOpen
        ? `<div class="box" aria-label="对比结果">
            <div class="compare-head"><span class="badge neutral">对比${compareTranslation && (state.compareResult?.engineLabel || state.compareResult?.engine)
              ? ` · ${escapeHtml(state.compareResult.engineLabel || state.compareResult.engine || "")}` : ""}</span>
              ${canSwap ? `<button type="button" class="btn-sec" data-act="use-comparison"
                title="本次复制和划线用这版" ${state.savingHighlight || state.updatingTranslation ? "disabled" : ""}>用这版</button>` : ""}
            </div>
            ${state.compareLoading
              ? `<div><span class="spinner"></span> <span class="muted">对照翻译中…</span></div>`
              : `<div role="status">${escapeHtml(sameTranslation ? "两版译文相同" : compareTranslation || state.compareResult?.error || "暂无对照结果")}</div>`}
          </div>`
        : ""}
      ${savedBanner(state, state.savedHighlight?.quoteZh?.trim() ? "已高亮保存" : "原文已保存", currentTranslation(data, state))}
      ${
        atlas && ((atlas.collocations?.length ?? 0) > 0 || (atlas.family?.length ?? 0) > 0 || atlas.tip)
          ? `<div class="box">
              ${
                (atlas.collocations?.length ?? 0) > 0
                  ? `<div class="chips"><span class="muted" style="margin-right:2px;">搭配</span>${atlas.collocations!
                      .slice(0, 4)
                      .map((c) => `<span class="chip">${escapeHtml(c)}</span>`)
                      .join("")}</div>`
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
              ${atlas.tip ? `<div class="muted">提示：${escapeHtml(atlas.tip)}</div>` : ""}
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
                  ${state.tips.contextMeaning ? `<div style="font-size:12px;">本句含义：<b>${escapeHtml(state.tips.contextMeaning)}</b></div>` : ""}
                  ${(state.tips.tips ?? [])
                    .map((tip) => `<div class="tip-item"><div><span class="badge neutral">${escapeHtml(tip.kind)}</span> ${escapeHtml(tip.content)}</div></div>`)
                    .join("")}
                </div>`
              : ""
      }
      ${
        contexts.length > 0
          ? `<button type="button" class="ctx-toggle" data-act="toggle-contexts" aria-expanded="${Boolean(state.contextsOpen)}">
              <span>历史遭遇语境（${contexts.length} 条）</span>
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
          <button type="button" class="btn-sec" data-act="copy" ${state.loading ? "disabled" : ""} title="复制当前结果 (C)">复制</button>
          ${
            isTerm && !state.tips?.ok && data?.ok
              ? `<button type="button" class="btn-sec" data-act="word-tips" ${state.tipsLoading ? "disabled" : ""}>${state.tipsLoading ? "生成中…" : "记忆技巧"}</button>`
              : ""
          }
          ${
            isAnalyzableSentence(opts.text) && !state.analysis && data?.ok
              ? `<button type="button" class="btn-sec" data-act="analyze" ${state.analyzing ? "disabled" : ""}>${state.analyzing ? "拆解中…" : "析句"}</button>`
              : ""
          }
          ${
            isTerm && !vocab && data?.ok
              ? `<button type="button" class="btn-sec" data-act="known">已认识</button>`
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
              ? `<button type="button" class="btn-pri" data-act="save-vocab" ${state.loading || !data?.ok || missingWord ? "disabled" : ""}>${vocab ? "追加语境" : state.saved ? "已收藏" : "收藏生词"}</button>`
              : state.saved
                ? `<button type="button" class="btn-pri" data-act="continue">继续阅读</button>`
                : `<button type="button" class="btn-pri" data-act="save-quote" ${state.loading || !data || data.offline || state.savingHighlight ? "disabled" : ""}>${state.savingHighlight ? "保存中…" : mainTranslation || compareTranslation ? "高亮保存" : "保存原文"}</button>`
          }
        </div>
      </div>
    </div>
  `;

  return { html, atlas, isTerm, title, mainTranslation, vocab };
}

export const SELECTION_POPOVER_CSS = `
      :host { all: initial; }
      * { box-sizing: border-box; font-family: "LXGW WenKai", "Noto Serif SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
      button:focus-visible, input:focus-visible, textarea:focus-visible {
        outline: 2px solid #e96f1a;
        outline-offset: 2px;
      }
      .pill {
        pointer-events: auto;
        position: fixed;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 5px 10px;
        border-radius: 999px;
        border: 1px solid rgba(233, 111, 26, 0.34);
        background: #fffdf9;
        color: #241f1a;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        box-shadow: 0 6px 20px rgba(24, 18, 12, 0.14);
        transition: background-color 0.12s ease, border-color 0.12s ease;
      }
      .pill:hover { background: #fff4e8; border-color: rgba(233, 111, 26, 0.56); }
      .pill:active { opacity: 0.78; }
      .dot { width: 7px; height: 7px; border-radius: 999px; background: #e96f1a; flex-shrink: 0; }
      .card {
        pointer-events: auto;
        position: fixed;
        width: 392px;
        max-width: calc(100vw - 20px);
        max-height: min(560px, calc(100vh - 20px));
        display: flex;
        flex-direction: column;
        border-radius: 16px;
        border: 1px solid rgba(36, 31, 26, 0.12);
        background: #fffdf9;
        color: #241f1a;
        box-shadow: 0 20px 52px rgba(20, 15, 10, 0.22);
        overflow: hidden;
      }
      @media (prefers-color-scheme: dark) {
        .pill { background: #23201c; color: #f5f2ed; border-color: rgba(255, 154, 79, 0.38); }
        .pill:hover { background: #2e2924; }
        .card { background: #1e1c19; color: #f5f2ed; border-color: rgba(255, 255, 255, 0.12); }
        .head { background: rgba(255, 255, 255, 0.04) !important; border-color: rgba(255, 255, 255, 0.08) !important; }
        .box { background: rgba(255, 255, 255, 0.05) !important; border-color: rgba(255, 255, 255, 0.09) !important; }
        .chip { background: rgba(255, 255, 255, 0.07) !important; border-color: rgba(255, 255, 255, 0.1) !important; color: #e5dfd8 !important; }
        .btn-sec { background: rgba(255, 255, 255, 0.08) !important; color: #f5f2ed !important; border-color: rgba(255, 255, 255, 0.12) !important; }
        .btn-sec:hover { background: rgba(255, 255, 255, 0.14) !important; }
        .seg button { color: #b7afa6 !important; }
        .seg button.active { background: rgba(255, 255, 255, 0.14) !important; color: #fff !important; }
        .foot { border-color: rgba(255, 255, 255, 0.08) !important; }
        .fam button, .fsrs-btn { background: rgba(255, 255, 255, 0.06) !important; color: #e5dfd8 !important; border-color: rgba(255, 255, 255, 0.12) !important; }
        .fam button.active { background: rgba(233, 111, 26, 0.25) !important; color: #ffab6e !important; border-color: rgba(255, 171, 110, 0.5) !important; }
        .audio-pill { background: rgba(255, 255, 255, 0.08) !important; color: #efeae4 !important; border-color: rgba(255, 255, 255, 0.12) !important; }
        .ctx-item { background: rgba(255, 255, 255, 0.04) !important; border-color: rgba(255, 255, 255, 0.08) !important; }
        .hl-note-input { background: rgba(255, 255, 255, 0.07) !important; color: #f5f2ed !important; border-color: rgba(255, 255, 255, 0.14) !important; }
        .hl-dot.active { border-color: #f5f2ed !important; }
      }
      .head {
        display: flex; flex-direction: column; gap: 6px;
        padding: 10px 12px 8px; background: #faf6f0; border-bottom: 1px solid rgba(36, 31, 26, 0.08);
      }
      .head-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .head-sub { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 22px; flex-wrap: wrap; }
      .title-row { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; flex-wrap: wrap; }
      .term { font-size: 16px; font-weight: 700; word-break: break-word; }
      .ipa-row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; min-width: 0; }
      .ipa { font-size: 11px; font-family: ui-monospace, SFMono-Regular, monospace; opacity: 0.68; white-space: nowrap; }
      .audio-pill {
        border: 1px solid rgba(36, 31, 26, 0.12); background: #fff; color: #3d352e;
        border-radius: 6px; padding: 1px 6px; font-size: 10.5px; font-weight: 600; cursor: pointer;
        display: inline-flex; align-items: center; gap: 3px; transition: background-color 0.12s ease;
      }
      .audio-pill:hover { background: #fff1e4; border-color: rgba(233, 111, 26, 0.35); color: #b54e0b; }
      .audio-pill:disabled { opacity: 0.55; cursor: default; }
      .icon-btn {
        border: none; background: transparent; color: inherit; opacity: 0.65; cursor: pointer;
        width: 24px; height: 24px; border-radius: 6px; display: inline-flex; align-items: center; justify-content: center;
        flex-shrink: 0; transition: background-color 0.12s ease, opacity 0.12s ease;
      }
      .icon-btn:hover { opacity: 1; background: rgba(36, 31, 26, 0.07); }
      .icon-btn:active { opacity: 0.72; }
      .seg { display: inline-flex; flex-wrap: wrap; gap: 2px; padding: 2px; border-radius: 8px; background: rgba(36, 31, 26, 0.06); }
      .seg button {
        border: none; background: transparent; color: #6e665d; font-size: 10.5px; font-weight: 500;
        padding: 2px 6px; border-radius: 6px; cursor: pointer; transition: background-color 0.12s ease, color 0.12s ease;
      }
      .seg button.active { background: #fff; color: #241f1a; font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,0.08); }
      .engine-current { align-self: center; padding: 2px 5px; font-size: 10.5px; opacity: 0.72; }
      .engine-default { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 3px 8px; font-size: 11px; }
      .engine-default > div { display: flex; gap: 5px; }
      .engine-default button { border: 0; padding: 2px 4px; border-radius: 5px; background: transparent; color: inherit; font-size: inherit; text-decoration: underline; cursor: pointer; }
      .engine-default button:hover { background: rgba(128, 128, 128, 0.14); }
      .engine-default button[aria-disabled="true"] { opacity: 0.65; text-decoration: none; cursor: default; }
      .head, .foot { flex-shrink: 0; }
      .body { min-height: 0; padding: 11px 13px; overflow-y: auto; overflow-wrap: anywhere; display: flex; flex-direction: column; gap: 9px; font-size: 13px; line-height: 1.55; }
      .body:focus-visible { outline: 2px solid #e96f1a; outline-offset: -2px; }
      .body > * { flex-shrink: 0; }
      .vocab-bar {
        display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
        padding: 6px 10px; border-radius: 10px; background: rgba(233, 111, 26, 0.09); border: 1px solid rgba(233, 111, 26, 0.22);
        font-size: 11px;
      }
      .vocab-label { color: #b54e0b; font-weight: 600; }
      .fam { display: inline-flex; gap: 3px; }
      .fam button {
        border: 1px solid rgba(36, 31, 26, 0.12); background: #fff; color: #6b635b;
        width: 22px; height: 20px; border-radius: 5px; font-size: 10.5px; cursor: pointer; font-weight: 600;
      }
      .fam button.active { background: rgba(233, 111, 26, 0.18); color: #b54e0b; border-color: rgba(233, 111, 26, 0.5); }
      .sense-row { display: flex; gap: 10px; align-items: flex-start; }
      .atlas-img {
        width: 74px; height: 74px; border-radius: 10px; object-fit: cover; flex-shrink: 0;
        border: 1px solid rgba(36, 31, 26, 0.1); background: #f3ede4;
      }
      .box {
        padding: 9px 11px; border-radius: 10px; background: #f8f4ee; border: 1px solid rgba(36, 31, 26, 0.07);
        display: flex; flex-direction: column; gap: 5px;
      }
      .compare-head, .saved-choice { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .compare-head .badge { align-self: center; }
      .saved-choice span { flex:1 1 120px; min-width:0; overflow-wrap:anywhere; }
      .badge-row { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
      .badge {
        display: inline-block; padding: 1px 6px; border-radius: 5px; font-size: 10px; font-weight: 600;
        background: rgba(233, 111, 26, 0.14); color: #b54e0b; align-self: flex-start;
      }
      .badge.neutral { background: rgba(36, 31, 26, 0.07); color: inherit; opacity: 0.85; }
      .badge.blue { background: rgba(37, 99, 235, 0.12); color: #1d4ed8; }
      .main-tr { font-size: 14.5px; line-height: 1.62; font-weight: 500; }
      .muted { opacity: 0.68; font-size: 11.5px; }
      .orig-text { font-size: 12.5px; line-height: 1.5; opacity: 0.82; }
      .chips { display: flex; flex-wrap: wrap; gap: 4px; }
      .chip {
        padding: 2px 7px; border-radius: 6px; font-size: 11px;
        background: rgba(36, 31, 26, 0.05); border: 1px solid rgba(36, 31, 26, 0.08);
      }
      .chip.trunk { background: rgba(245, 158, 11, 0.16); border-color: rgba(217, 119, 6, 0.35); }
      .chip.mono { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 10.5px; }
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
        font-size: 11.5px;
      }
      .ctx-meta { display: flex; align-items: center; gap: 5px; font-size: 10px; opacity: 0.72; }
      .ctx-thumb {
        margin-top: 4px; width: 136px; height: 76px; border-radius: 6px; object-fit: cover;
        border: 1px solid rgba(36, 31, 26, 0.1);
      }
      .tip-item { display: flex; flex-direction: column; gap: 2px; font-size: 11.5px; line-height: 1.5; }
      .saved-banner {
        display: flex; flex-direction: column; gap: 6px;
        padding: 8px 10px; border-radius: 10px;
        background: rgba(21, 128, 61, 0.09); border: 1px solid rgba(21, 128, 61, 0.24);
        font-size: 11.5px;
      }
      .saved-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; color: #15803d; font-weight: 600; }
      .saved-head button { min-height: 22px; font-size: 11px; }
      [data-act="practice-highlight"][aria-disabled="true"] { cursor: wait; opacity: 0.68; }
      @media (prefers-color-scheme: dark) {
        .saved-head { color: #85d9a5; }
      }
      .foot {
        display: flex; flex-direction: column; gap: 7px;
        padding: 9px 12px; border-top: 1px solid rgba(36, 31, 26, 0.08);
      }
      .foot-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
      .foot-group { display: inline-flex; align-items: center; gap: 5px; flex-wrap: wrap; }
      .btn-pri, .btn-sec {
        border-radius: 8px; padding: 5px 10px; font-size: 11.5px; font-weight: 600; cursor: pointer;
        border: 1px solid transparent; transition: opacity 0.12s ease, background-color 0.12s ease;
        display: inline-flex; align-items: center; gap: 4px;
      }
      .btn-pri { background: #e96f1a; color: #fff; }
      .btn-pri:hover { background: #d56213; }
      .btn-pri:active { opacity: 0.82; }
      .btn-pri:disabled { opacity: 0.55; cursor: default; }
      .btn-sec { background: #f2ede6; color: #2d2721; border-color: rgba(36, 31, 26, 0.1); }
      .btn-sec:hover { background: #e8e1d7; }
      .btn-sec:active { opacity: 0.78; }
      .btn-sec:disabled { opacity: 0.55; cursor: default; }
      .fsrs-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; width: 100%; }
      .fsrs-btn {
        border: 1px solid rgba(36, 31, 26, 0.12); background: #fff; color: #3a322b;
        border-radius: 7px; padding: 4px 2px; font-size: 11px; font-weight: 600; cursor: pointer;
      }
      .fsrs-btn:hover { background: #fff1e4; border-color: rgba(233, 111, 26, 0.4); }
      .fsrs-btn.g1 { color: #b91c1c; }
      .fsrs-btn.g2 { color: #b45309; }
      .fsrs-btn.g3 { color: #15803d; }
      .fsrs-btn.g4 { color: #1d4ed8; }
      .foot .hl-bar { width: auto; }
      .hl-bar { display: flex; align-items: center; gap: 6px; width: 100%; }
      .hl-dot {
        width: 17px; height: 17px; border-radius: 999px; border: 2px solid transparent; cursor: pointer; padding: 0;
        flex-shrink: 0; transition: border-color 0.12s ease;
      }
      .hl-dot.active { border-color: #241f1a; }
      .hl-note-input {
        flex: 1; min-width: 0; border-radius: 7px; border: 1px solid rgba(36,31,26,0.14);
        background: #fff; color: inherit; padding: 4px 8px; font-size: 11.5px;
      }
      .spinner {
        display: inline-block; width: 11px; height: 11px; border-radius: 999px;
        border: 2px solid rgba(233, 111, 26, 0.25); border-top-color: #e96f1a;
        animation: spin 0.7s linear infinite; vertical-align: -1px;
      }
      @keyframes spin { to { transform: rotate(360deg); } }
    `;
