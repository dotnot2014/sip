/**
 * [INPUT]: 已保存的划线、当前选区及其仍在显示的卡片。
 * [OUTPUT]: 选区卡与旧划线共用译文回执。批注、选用的译文和手动改译分开提交。练习只用持久化编号。
 * [POS]: 选区卡和网页划线共用的写入操作。编辑中的批注独立于上次存入 Sip 的内容。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { bindHighlightPractice } from "./highlightPractice.ts";
import type { CardUiState, PopoverOpenOptions } from "./selectionPopoverModel.ts";
import { sendBgMessage } from "./storage.ts";
import type { WebHighlightItem } from "./types.ts";

async function storeTranslation(id: string, previousQuoteZh: string, quoteZh: string) {
  const res = await sendBgMessage<{ ok?: boolean; highlight?: WebHighlightItem; error?: string }>({
    type: "SIP_HIGHLIGHT_TRANSLATION", id, previousQuoteZh, quoteZh,
  }).catch(() => null);
  if (res?.ok && res.highlight?.id === id && res.highlight.quoteZh === quoteZh) {
    return { highlight: res.highlight, message: "划线译文已更新" };
  }
  return { highlight: null, message: res?.error || "译文尚未更新，请重试。" };
}

export function bindSavedEdits(
  card: HTMLElement, opts: PopoverOpenOptions, quoteZh: string,
  active: () => CardUiState | null, render: () => void,
): void {
  const id = active()?.savedHighlight?.id;
  if (!id) return;
  const input = card.querySelector<HTMLInputElement>("[data-role='quick-note']");
  const button = card.querySelector<HTMLButtonElement>("[data-act='save-note']");
  if (!input || !button) return;
  const current = () => {
    const state = active();
    return state?.savedHighlight?.id === id ? state : null;
  };
  bindHighlightPractice(card, id, () => Boolean(current()), (message) => {
    const state = current();
    if (!state) return;
    state.practiceMessage = message;
    render();
  });
  input.addEventListener("input", () => {
    const state = current();
    if (!state) return;
    state.hlNote = input.value;
    state.noteSavedMsg = undefined;
    card.querySelector("[data-note-status]")?.remove();
  });
  button.addEventListener("click", async () => {
    const state = current();
    if (!state || state.savingNote) return;
    const note = input.value.trim();
    state.savingNote = true;
    state.practiceMessage = undefined;
    button.disabled = true;
    button.textContent = "保存中…";
    const res = await sendBgMessage<{ ok?: boolean }>({
      type: "SIP_HIGHLIGHT_UPDATE", id, note,
    }).catch(() => null);
    const live = current();
    if (!live) return;
    live.savingNote = false;
    if (res?.ok && live.savedHighlight) {
      live.persistedHlNote = note;
      live.savedHighlight = { ...live.savedHighlight, note };
      opts.onHighlightAdded?.(live.savedHighlight);
    }
    live.noteSavedMsg = res?.ok
      ? (live.hlNote?.trim() === note ? "批注已保存" : "上一版批注已保存，当前修改尚未保存")
      : "批注保存失败，请重试";
    render();
  });

  const update = card.querySelector<HTMLButtonElement>("[data-act='update-translation']");
  update?.addEventListener("click", async () => {
    const state = current();
    if (!state || state.updatingTranslation || !quoteZh || !state.savedHighlight) return;
    const previousQuoteZh = state.savedHighlight.quoteZh ?? "";
    if (previousQuoteZh.trim() === quoteZh) return;
    state.updatingTranslation = true;
    state.practiceMessage = undefined;
    state.translationMessage = undefined;
    render();
    const res = await storeTranslation(id, previousQuoteZh, quoteZh);
    const live = current();
    if (!live) return;
    live.updatingTranslation = false;
    live.translationMessage = res.message;
    if (res.highlight) {
      // 更新译文时批注也可能刚保存。只合并本次请求负责的字段。
      live.savedHighlight = { ...res.highlight, note: live.persistedHlNote ?? res.highlight.note };
      opts.onHighlightAdded?.(live.savedHighlight);
    }
    render();
  });
}

// 切到改译时只隐藏批注。保留未提交的文字和输入位置。
export function bindTranslationEditor(panel: HTMLElement, item: WebHighlightItem): void {
  const edit = panel.querySelector<HTMLButtonElement>("[data-act='edit-translation']");
  if (!edit || !item.externalId?.startsWith("ext-hl:")) return;
  const viewing = panel.querySelector<HTMLElement>("[data-role='note-view']")!;
  const editing = panel.querySelector<HTMLElement>("[data-role='translation-editor']")!;
  const input = editing.querySelector("textarea")!;
  const save = editing.querySelector<HTMLButtonElement>("[data-act='save-translation']")!;
  const cancel = editing.querySelector<HTMLButtonElement>("[data-act='cancel-translation']")!;
  const status = panel.querySelector<HTMLElement>(".status")!;
  const original = () => item.quoteZh ?? "";
  const refresh = () => {
    viewing.querySelector<HTMLElement>(".zh")!.textContent = original();
    edit.textContent = original() ? "改译" : "补上译文";
  };
  refresh();
  edit.hidden = false;
  edit.addEventListener("click", () => {
    input.value = original();
    status.textContent = "";
    viewing.hidden = true;
    editing.hidden = false;
    input.focus({ preventScroll: true });
    input.select();
  });
  const close = () => {
    editing.hidden = true;
    viewing.hidden = false;
    edit.focus({ preventScroll: true });
  };
  cancel.addEventListener("click", () => {
    status.textContent = "";
    close();
  });
  editing.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") cancel.click();
    else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) save.click();
    else return;
    event.stopPropagation();
    event.preventDefault();
  });
  save.addEventListener("click", async () => {
    const next = input.value.trim();
    if (!next) {
      status.textContent = "请先写下译文。";
      input.focus();
      return;
    }
    if (next === original().trim()) {
      status.textContent = "";
      return close();
    }
    save.disabled = cancel.disabled = input.readOnly = true;
    status.textContent = "正在保存译文…";
    const result = await storeTranslation(item.id, original(), next);
    save.disabled = cancel.disabled = input.readOnly = false;
    status.textContent = result.message;
    if (!result.highlight) return;
    item.quoteZh = result.highlight.quoteZh;
    refresh();
    if (panel.isConnected) close();
  });
}
