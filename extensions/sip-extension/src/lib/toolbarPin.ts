/**
 * [INPUT]: Chrome MV3 安装事件、工具栏状态和本地使用回执。
 * [OUTPUT]: 首装时按需打开固定指南。跳过后首次使用成功，弹窗仅提醒一次。
 * [POS]: 后台、弹窗和指南共用。固定选择只由浏览器保存。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
type ChromeApi = typeof import("@wxt-dev/browser").browser;

export function toolbarApi() {
  const api = (globalThis as { chrome?: ChromeApi }).chrome;
  return api?.runtime?.getManifest?.().manifest_version === 3 ? api : undefined;
}

export async function readPin(api: ChromeApi): Promise<boolean | undefined> {
  try {
    return (await api.action.getUserSettings()).isOnToolbar;
  } catch {
    // 旧浏览器不能查询时仍可手动查看图示。
    return undefined;
  }
}

export function registerPinGuide() {
  const api = toolbarApi();
  if (!api) return;
  api.action?.onUserSettingsChanged?.addListener(({ isOnToolbar }) => {
    if (isOnToolbar) void deferPinReminder(false);
  });
  api.runtime.onInstalled.addListener(async ({ reason }) => {
    if (reason !== "install" || await readPin(api) === true) return;
    try {
      await api.tabs.create({ url: api.runtime.getURL("welcome.html") });
    } catch {
      // 浏览器拒绝开页时，保留弹窗入口。不在下次启动重试。
    }
  });
}

// 只保留提示阶段，不存网页、译文、时间或用户标识。
const reminder = "sip_pin_reminder";
export async function deferPinReminder(later: boolean) {
  const local = toolbarApi()?.storage?.local;
  if (!local) return;
  try {
    if (!later) return await local.remove(reminder);
    if (!(await local.get(reminder))[reminder]) await local.set({ [reminder]: "waiting" });
  } catch { /* 存储不可用时跳过提醒 */ }
}

export async function recordPinMilestone(type: unknown, result: unknown) {
  const local = toolbarApi()?.storage?.local;
  const reply = result as {ok?: boolean; translations?: unknown; articleId?: string; episodeId?: string};
  if (!local || !reply?.ok) return;
  const translated = type === "SIP_TRANSLATE_BATCH" && Array.isArray(reply.translations)
    && reply.translations.some(line => typeof line === "string" && line.trim());
  const saved = type === "SIP_CLIP_INGEST" && (reply.articleId || reply.episodeId);
  if (!translated && !saved) return;
  try {
    if ((await local.get(reminder))[reminder] === "waiting") await local.set({ [reminder]: "ready" });
  } catch { /* 不影响正常使用 */ }
}

export async function showPinLink(slot: HTMLElement) {
  const api = toolbarApi();
  if (!api || await readPin(api) === true || !slot.isConnected) return;
  const link = document.createElement("a");
  link.href = api.runtime.getURL("welcome.html");
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = "如何固定";
  link.className = "popup-foot-link";
  slot.replaceWith(link);
  const local = api.storage.local;
  if ((await local.get(reminder).catch(() => ({} as Record<string, unknown>)))[reminder] !== "ready"
    || !link.isConnected) return;
  const note = document.createElement("div");
  note.style.cssText = "display:flex;align-items:center;justify-content:space-between;padding:6px 12px;border-radius:12px;background:#f78c2218";
  const tip = link.cloneNode(false) as HTMLAnchorElement;
  tip.textContent = "固定小猫，下次一键打开 Sip";
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.setAttribute("aria-label", "不再提醒");
  dismiss.textContent = "×";
  dismiss.style.cssText = "font-size:18px;background:none;color:inherit;border:none;cursor:pointer;padding:4px 8px";
  dismiss.onclick = () => note.remove();
  note.append(tip, dismiss);
  link.parentElement?.before(note);
  await local.set({ [reminder]: "shown" }).catch(() => {});
}
