/**
 * [INPUT]: 原文段落、对应译文节点、翻译结果和重试动作。
 * [OUTPUT]: 按段展示译文并保留同段原文快照。失败时保留原文且可重试。
 * [POS]: 队列、悬停与缓存共用的段落展示逻辑。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
const renderedTranslations = new WeakMap<Element, {
  paragraph: HTMLElement;
  original: string;
  translation: string;
}>();

export function readRenderedTranslation(node: Element) {
  const line = renderedTranslations.get(node);
  return line && node.isConnected && node.parentElement === line.paragraph
    && node.textContent === line.translation ? line : undefined;
}

export function revealTranslationOriginal(node: Element): void {
  const line = readRenderedTranslation(node);
  if (line && document.documentElement.dataset.sipDisplayMode === "translation-only") {
    line.paragraph.dataset.sipCompare = "1";
  }
}

export function commitTranslation(
  el: HTMLElement, node: HTMLElement, original: string, translation: string,
  retry: () => void, error = "",
): void {
  if (node.parentElement !== el) return;
  delete node.dataset.sipLoading;
  renderedTranslations.delete(node);
  const value = translation.trim();
  if (!value) {
    node.dataset.sipError = "1";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "重试本段";
    button.title = error || "本段暂时没有译文";
    button.style.cssText = "all:unset;cursor:pointer;font:inherit;color:inherit;text-decoration:underline;text-underline-offset:3px";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (node.isConnected && el.isConnected) retry();
    }, { once: true });
    node.replaceChildren(button);
    return;
  }
  if (value === original.trim()) {
    node.remove();
    return;
  }
  node.textContent = value;
  renderedTranslations.set(node, { paragraph: el, original, translation: value });
  el.dataset.sipReady = "1";
  // 不抢走选词。仅译文模式下，点一下即可对照这一段，再点收起。
  node.title = "仅译文时，单击对照原文";
  node.addEventListener("click", (e) => {
    if (document.documentElement.dataset.sipDisplayMode !== "translation-only" ||
        e.defaultPrevented || e.detail > 1 || window.getSelection()?.isCollapsed === false) return;
    if (el.dataset.sipCompare) delete el.dataset.sipCompare;
    else el.dataset.sipCompare = "1";
  });
}
