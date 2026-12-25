/**
 * [INPUT]: Sip 的网页划线、选区或批注卡和当前页面。sendBgMessage 向后台发送划线编号。
 * [OUTPUT]: 仅在真实点击或键盘确认时请求指定练习。重绘时保留等待状态，不连续发送。
 * [POS]: 已存划线和选区卡共用的「考考我」。卡片自行显示提示，草稿不参与练习。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sendBgMessage } from "./storage.ts";
import type { WebHighlightItem } from "./types.ts";

export function practiceButton(item: WebHighlightItem, style: "audio-pill" | "btn-sec"): string {
  if (!item.id?.trim() || !item.externalId?.startsWith("ext-hl:") || item.id === item.externalId
      || !item.quoteOrig?.trim()) return "";
  return `<button type="button" class="${style}" data-act="practice-highlight"
    aria-label="考考我" title="在 Sip 里练习这条划线，使用已保存的译文和批注">考考我</button>`;
}

// 选区卡切换引擎时会重建按钮。请求属于原来的卡片和划线。
const attempts = new WeakMap<HTMLElement, { busy: boolean; sentAt?: number }>();

export function bindHighlightPractice(
  panel: HTMLElement, id: string, current: () => boolean, show: (message: string) => void,
) {
  const button = panel.querySelector<HTMLButtonElement>("[data-act='practice-highlight']");
  if (!button) return;
  const attempt = attempts.get(panel) ?? { busy: false };
  attempts.set(panel, attempt);
  const refresh = () => {
    const trigger = panel.querySelector<HTMLButtonElement>("[data-act='practice-highlight']");
    if (!trigger) return;
    trigger.setAttribute("aria-disabled", String(attempt.busy));
    trigger.setAttribute("aria-busy", String(attempt.busy));
    trigger.textContent = attempt.busy ? "发送中" : "考考我";
  };
  refresh();
  button.addEventListener("click", async (event) => {
    if (!event.isTrusted || !button.isConnected || !current() || attempt.busy) return;
    if (attempt.sentAt !== undefined && performance.now() - attempt.sentAt < 650) return;
    if (panel.querySelector("[data-act='save-note']:disabled,[data-act='save']:disabled,[data-act='update-translation']:disabled")) {
      show("请等保存完成后再试。");
      return;
    }
    attempt.busy = true;
    show("");
    refresh();
    const result = await sendBgMessage<{ ok?: boolean; highlightId?: string; error?: string }>({
      type: "SIP_HIGHLIGHT_PRACTICE", id,
    }).catch(() => null);
    attempt.busy = false;
    if (!panel.isConnected || !current()) return;
    refresh();
    if (result?.ok && result.highlightId === id) {
      attempt.sentAt = performance.now();
      show("已发送到 Sip");
    } else {
      show(result?.error || "未能打开练习，请刷新网页后重试。");
    }
  });
}
