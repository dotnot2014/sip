/**
 * [INPUT]: 扩展连接状态、当前标签、本地偏好与多倍率图标。
 * [OUTPUT]: 首屏展示页面操作。按需展开本机语音、翻译、网页工具与字幕偏好。
 * [POS]: 用打开弹窗时的标签编号发起剪藏和伴读。剪藏回执由来源页显示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { bindVoiceSettings, voiceGroup } from "../../lib/voiceSettings";
import { filePage } from "../../lib/voicePanel";
import type { ClipResult } from "../../lib/clipReceipt";
import { matchesDomain, normalizeHost, toggleDomainInList } from "../../lib/domainRules";
import { detectPdfOrArxivUrl } from "../../lib/readability";
import { getBrowserRuntime, sendBgMessage } from "../../lib/storage";
import {
  DEFAULT_EXT_SETTINGS,
  type BilingualDisplayMode,
  type BilingualStyle,
  type BridgeStatus,
  type DifficultMode,
  type EnglishLevel,
  type ExtSettings,
  type PdfDetectResult,
  type TranslateEngine,
  type TranslatePersona,
} from "../../lib/types";

interface TabState {
  host: string;
  url: string;
  title: string;
  bilingualActive: boolean;
  displayMode: BilingualDisplayMode;
  vocabHighlightEnabled: boolean;
  vocabHitCount: number;
  difficultHitCount: number;
  isYouTube: boolean;
  videoPlatform?: string | null;
  pdfInfo?: PdfDetectResult | null;
  isAutoDomain: boolean;
  isDisabledDomain: boolean;
}

const app = document.getElementById("app")!;

let status: BridgeStatus = { connected: false, bridgeUrl: "http://127.0.0.1:41937" };
let settings: ExtSettings = { ...DEFAULT_EXT_SETTINGS };
let tabState: TabState = {
  host: "",
  url: "",
  title: "",
  bilingualActive: false,
  displayMode: "bilingual",
  vocabHighlightEnabled: true,
  vocabHitCount: 0,
  difficultHitCount: 0,
  isYouTube: false,
  videoPlatform: null,
  pdfInfo: null,
  isAutoDomain: false,
  isDisabledDomain: false,
};
let pillSaveError = false;
let pairingOpen = false;
let feedbackMsg = "";
let feedbackErr = false;
let busyClip = false;
let clipFailed = false;
let sourceTabId: number | undefined;
let busyPair = false;
let busyPdf = false;
let activeWindowId: number | undefined;

async function queryActiveTab(msg: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const api = getBrowserRuntime();
  if (!api?.tabs?.query || !api?.tabs?.sendMessage) return null;
  const tabs = await api.tabs.query({ active: true, currentWindow: true });
  const id = tabs[0]?.id;
  if (typeof id !== "number") return null;
  return (await api.tabs.sendMessage(id, msg).catch(() => null)) as Record<string, unknown> | null;
}

function showMsg(msg: string, isErr = false): void {
  feedbackMsg = msg;
  feedbackErr = isErr;
  render();
}

function render(): void {
  const stats = status.vocabStats;
  const styles: Array<[BilingualStyle, string]> = [
    ["subtle", "柔和"],
    ["tint", "淡底"],
    ["underline", "下划线"],
    ["blur", "模糊背诵"],
  ];
  const engines: Array<[TranslateEngine, string]> = [
    ["auto", "智能"],
    ["ai", "AI"],
    ["google", "Google"],
    ["microsoft", "微软"],
    ["bilibili", "B站"],
  ];
  const personas: Array<[TranslatePersona, string]> = [
    ["standard", "标准"],
    ["tech", "技术"],
    ["academic", "学术"],
    ["qiaomu", "乔木"],
  ];
  const levels: Array<[EnglishLevel, string]> = [
    ["off", "关"],
    ["gaokao", "高考"],
    ["cet4", "四级"],
    ["cet6", "六级"],
    ["kaoyan", "考研"],
    ["toefl_ielts", "托福"],
    ["gre", "GRE"],
  ];
  const isAuto = matchesDomain(tabState.host, settings.autoBilingualDomains);
  const isDisabled = matchesDomain(tabState.host, settings.disabledDomains);
  const hiddenRules = settings.hiddenPillDomains.filter((rule) => matchesDomain(tabState.host, [rule]));
  const canRestore = settings.showFloatingPill && hiddenRules.length > 0 && !isDisabled && !tabState.videoPlatform;
  const inherited = hiddenRules.some((rule) => normalizeHost(rule) !== normalizeHost(tabState.host));
  const pillHint = !settings.showFloatingPill ? "在网页右侧显示 Sip 快捷菜单"
    : isDisabled ? "此站已暂停 Sip"
    : tabState.videoPlatform ? "播放页自动隐藏，避免遮挡视频"
    : canRestore ? "此站已隐藏悬浮球"
    : "点击网页右侧的 S 可选择隐藏范围";
  const pdfInfo = tabState.pdfInfo;
  const videoLabel =
    tabState.videoPlatform === "bilibili"
      ? "（B站）"
      : tabState.videoPlatform === "netflix"
        ? "（Netflix）"
        : tabState.isYouTube
          ? "（YouTube）"
          : "";

  const expanded = Array.from(app.querySelectorAll<HTMLDetailsElement>("details[open]"), (item) => item.id);
  const focusId = document.activeElement?.id;
  app.innerHTML = `
    <div class="wrap">
      <div class="header">
        <div class="brand">
          <img src="/icon/24.png" width="24" height="24" alt="" sizes="24px"
               srcset="/icon/24.png 24w, /icon/32.png 32w, /icon/40.png 40w,
                       /icon/48.png 48w, /icon/64.png 64w, /icon/128.png 128w" />
          <span class="brand-title">Sip · 细品</span>
        </div>
        <span class="status-pill ${status.connected ? "ok" : "err"}">
          <span class="dot"></span>
          ${status.connected ? "已连接本机" : "未连接"}
        </span>
      </div>

      ${
        status.connected
          ? ""
          : `<div class="card">
              <div class="row-desc">请打开 Sip 桌面端并连接，再使用翻译、查词和剪藏。</div>
              <div style="display:flex;gap:6px;">
                <button id="btn-autopair" class="btn-pri" style="flex:1;" ${busyPair ? "disabled" : ""}>
                  ${busyPair ? "连接中…" : "连接本机 Sip"}
                </button>
                <button id="btn-toggle-pair" class="btn-sec">连接码</button>
              </div>
              ${
                pairingOpen
                  ? `<div style="display:flex;gap:6px;">
                      <input id="pair-code" class="pair-input" placeholder="粘贴 sip://connect?url=...&token=..." />
                      <button id="btn-apply-pair" class="btn-sec">绑定</button>
                    </div>`
                  : ""
              }
            </div>`
      }

      ${
        pdfInfo && status.connected
          ? `<button id="btn-import-pdf" class="btn-pdf" ${busyPdf ? "disabled" : ""}>
              ${busyPdf ? "正在下载导入 PDF…" : pdfInfo.isArxiv ? "导入此 arXiv 论文到 Sip 精读" : "导入此 PDF 到 Sip 双语精读"}
            </button>`
          : ""
      }

      <button id="btn-bilingual" class="btn-pri" title="Alt+T">
        ${tabState.bilingualActive ? "还原当前网页原文" : "翻译当前网页"}
      </button>
      <div class="actions">
        <button id="btn-companion" class="btn-sec" title="打开伴读（Alt+B）">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/></svg>
          <span>伴读</span>
        </button>

        <button id="btn-spotlight" class="btn-sec" title="检索 Sip 知识库（⌘⇧K）">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          <span>检索</span>
        </button>
        <button id="btn-clip" class="btn-sec" title="剪藏当前网页到 Sip（Alt+S）" ${busyClip || sourceTabId === undefined ? "disabled" : ""}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M5 4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v18l-7-5-7 5z"/></svg>
          ${busyClip ? "正在剪藏…" : clipFailed ? "重试剪藏" : "剪藏"}
        </button>
      </div>

      ${
        tabState.host
          ? `<div class="site-bar">
              <span class="site-host">${tabState.host}</span>
              <div class="site-pills">
                <button id="btn-auto-domain" class="mini-pill ${isAuto ? "active" : ""}">自动双语</button>
                <button id="btn-pause-domain" class="mini-pill ${isDisabled ? "active" : ""}">${isDisabled ? "已暂停" : "此站暂停"}</button>
              </div>
            </div>`
          : ""
      }

      ${feedbackMsg ? `<div class="msg ${feedbackErr ? "err" : ""}" role="status"></div>` : ""}

      <div class="preferences">
        <details name="preferences" id="web-tools">
          <summary>网页工具<span>${canRestore ? "此站已隐藏悬浮球" : "悬浮球 · 划词 · 标注"}</span></summary>
          <div class="options">
            <div class="row">
              <label class="row-label" for="tog-pill">
                <span class="row-title">显示网页悬浮球</span>
                <span class="row-desc" id="pill-description">${pillHint}</span>
              </label>
              ${canRestore ? `<button type="button" class="mini-pill" id="restore-pill">${inherited ? "恢复整站" : "在此站恢复"}</button>` : ""}
              <input id="tog-pill" aria-label="显示网页悬浮球" aria-describedby="pill-description" type="checkbox" class="toggle" ${settings.showFloatingPill ? "checked" : ""} />
            </div>
            ${pillSaveError ? '<span class="msg err" role="alert">悬浮球设置未保存，请重试</span>' : ""}
            <div class="row">
              <div class="row-label">
                <span class="row-title">Option 悬停查词</span>
                <span class="row-desc">按住 Option 移到单词即刻出卡</span>
              </div>
              <input id="tog-hover" type="checkbox" class="toggle" ${settings.hoverModifier !== "off" ? "checked" : ""} />
            </div>
            <div class="row">
              <div class="row-label">
                <span class="row-title">恢复网页划线</span>
                <span class="row-desc">重访网页自动还原多色高亮与批注</span>
              </div>
              <input id="tog-wh" type="checkbox" class="toggle" ${settings.webHighlightsEnabled ? "checked" : ""} />
            </div>
            <div class="row">
              <div class="row-label">
                <span class="row-title">高亮生词</span>
                <span class="row-desc">本页 ${tabState.vocabHitCount} 处</span>
              </div>
              <input id="tog-vocab" type="checkbox" class="toggle" ${settings.vocabHighlightEnabled ? "checked" : ""} />
            </div>

            <div style="display:flex;flex-direction:column;gap:6px;padding-top:4px;border-top:1px solid var(--border);">
              <div class="row">
                <span class="row-title">难词标注${tabState.difficultHitCount > 0 ? ` · ${tabState.difficultHitCount} 词` : ""}</span>
                <div class="seg" ${settings.englishLevel === "off" ? "hidden" : ""}>
                  <button data-dmode="inline" class="${settings.difficultMode === "inline" ? "active" : ""}">行内释义</button>
                  <button data-dmode="highlight" class="${settings.difficultMode === "highlight" ? "active" : ""}">仅高亮</button>
                </div>
              </div>
              <div class="level-grid">
                ${levels
                  .map(
                    ([id, lbl]) =>
                      `<button data-level="${id}" class="level-chip ${settings.englishLevel === id ? "active" : ""}">${lbl}</button>`,
                  )
                  .join("")}
              </div>
            </div>
            ${status.connected ? `<div class="stats-row">
              <span>生词本 <b>${stats?.total ?? 0}</b> 词</span>
              <span>待复习 <b>${stats?.dueCount ?? 0}</b></span>
              <span>已掌握 <b>${stats?.masteredCount ?? 0}</b></span>
            </div>` : ""}
          </div>
        </details>
        <details name="preferences" id="translation">
          <summary>翻译设置<span>${settings.bilingualDisplayMode === "bilingual" ? "双语对照" : "仅看译文"} · ${engines.find(([id]) => id === settings.translateEngine)?.[1] ?? "智能"}</span></summary>
          <div class="options">
            <div class="row">
              <span class="row-desc">显示模式</span>
              <div class="seg">
                <button data-dismode="bilingual" class="${settings.bilingualDisplayMode === "bilingual" ? "active" : ""}">双语对照</button>
                <button data-dismode="translation-only" class="${settings.bilingualDisplayMode === "translation-only" ? "active" : ""}">仅看译文</button>
              </div>
            </div>
            <div class="row">
              <span class="row-desc">译文样式</span>
              <div class="seg">
                ${styles
                  .map(
                    ([id, lbl]) =>
                      `<button data-style="${id}" class="${settings.bilingualStyle === id ? "active" : ""}">${lbl}</button>`,
                  )
                  .join("")}
              </div>
            </div>
            <div class="row">
              <span class="row-desc">翻译引擎</span>
              <div class="seg">
                ${engines
                  .map(
                    ([id, lbl]) =>
                      `<button data-engine="${id}" class="${settings.translateEngine === id ? "active" : ""}">${lbl}</button>`,
                  )
                  .join("")}
              </div>
            </div>
            <div class="row" ${["auto", "ai"].includes(settings.translateEngine) ? "" : "hidden"}>
              <span class="row-desc">AI 口吻</span>
              <div class="seg">
                ${personas
                  .map(
                    ([id, lbl]) =>
                      `<button data-persona="${id}" class="${settings.translatePersona === id ? "active" : ""}">${lbl}</button>`,
                  )
                  .join("")}
              </div>
            </div>
            <div class="row" style="padding-top:4px;border-top:1px solid var(--border);">
              <div class="row-label">
                <span class="row-title">Shift 悬停单段翻译</span>
                <span class="row-desc">按住 Shift 移到段落即刻出译文</span>
              </div>
              <input id="tog-shift" type="checkbox" class="toggle" ${settings.shiftHoverParagraph ? "checked" : ""} />
            </div>
            <div class="row">
              <div class="row-label">
                <span class="row-title">输入框三连空格翻译</span>
                <span class="row-desc">中英自动互译，支持 ⌘Z 撤销</span>
              </div>
              <input id="tog-input-tr" type="checkbox" class="toggle" ${settings.inputTranslateEnabled ? "checked" : ""} />
            </div>
            <div class="row">
              <div class="row-label">
                <span class="row-title">悬停大图「译图」解读</span>
                <span class="row-desc">调用 Sip 视觉模型翻译信息图与图表</span>
              </div>
              <input id="tog-img" type="checkbox" class="toggle" ${settings.imageTranslateHover ? "checked" : ""} />
            </div>
          </div>
        </details>
        ${voiceGroup}
        <details name="preferences" id="captions">
          <summary>视频字幕<span>${settings.youtubeDualSubEnabled ? "双语字幕已开启" : "已关闭"}</span></summary>
          <div class="options">
            <div class="row">
              <div class="row-label">
                <span class="row-title">视频双语字幕与时间轴${videoLabel}</span>
                <span class="row-desc">YouTube / B站 / Netflix · 截帧入生词本</span>
              </div>
              <input id="tog-yt" type="checkbox" class="toggle" ${settings.youtubeDualSubEnabled ? "checked" : ""} />
            </div>
            <div class="row" ${settings.youtubeDualSubEnabled ? "" : "hidden"}>
              <div class="row-label">
                <span class="row-title">视频字幕智能断句合并</span>
                <span class="row-desc">将零散的字幕合成完整句子</span>
              </div>
              <input id="tog-merge" type="checkbox" class="toggle" ${settings.smartMergeCaptions ? "checked" : ""} />
            </div>
          </div>
        </details>
      </div>
      <div class="foot">双击查词 · ⌥T 双语 · ⌥B 伴读 · ⌥H 生词 · ⌥S 剪藏</div>
    </div>
  `;

  bindVoiceSettings(app.querySelector<HTMLDetailsElement>("#voice")!, async action=>{
    const tabs=getBrowserRuntime()?.tabs;
    if(!tabs || sourceTabId===undefined)return false;
    const response=await tabs.sendMessage(sourceTabId,{type:"LOCAL_VOICE",action,url:tabState.url}).catch(()=>null) as {ok:boolean}|null;
    return !!response?.ok;
  });
  for (const id of expanded) document.getElementById(id)?.setAttribute("open", "");
  if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
  const feedback = app.querySelector(".msg[role=status]");
  if (feedback) feedback.textContent = feedbackMsg;

  document.getElementById("btn-autopair")?.addEventListener("click", async () => {
    busyPair = true;
    render();
    status = await sendBgMessage<BridgeStatus>({ type: "SIP_AUTO_PAIR" }).catch(() => ({
      connected: false,
      bridgeUrl: status.bridgeUrl,
      error: "扩展后台暂不可用，请重试。",
    }));
    busyPair = false;
    showMsg(status.connected ? "已自动连接本机 Sip" : status.error || "连接失败", !status.connected);
    if (status.connected) {
      await queryActiveTab({ type: "REFRESH_VOCAB_HIGHLIGHTS" });
    }
  });

  document.getElementById("btn-toggle-pair")?.addEventListener("click", () => {
    pairingOpen = !pairingOpen;
    render();
  });

  document.getElementById("btn-apply-pair")?.addEventListener("click", async () => {
    const input = document.getElementById("pair-code") as HTMLInputElement | null;
    const code = input?.value?.trim() ?? "";
    if (!code) return;
    status = await sendBgMessage<BridgeStatus>({ type: "SIP_APPLY_PAIR_CODE", code }).catch(() => ({
      connected: false,
      bridgeUrl: status.bridgeUrl,
      error: "扩展后台暂不可用，请重试。",
    }));
    showMsg(status.connected ? "连接码已生效" : status.error || "连接失败", !status.connected);
  });

  document.getElementById("btn-import-pdf")?.addEventListener("click", async () => {
    if (!pdfInfo) return;
    busyPdf = true;
    render();
    const res = await sendBgMessage<{ ok?: boolean; error?: string }>({
      type: "SIP_IMPORT_PDF_URL",
      url: pdfInfo.pdfUrl,
      title: tabState.title || pdfInfo.suggestedTitle || "",
    }).catch((e) => ({ ok: false, error: e instanceof Error ? e.message : "导入失败" }));
    busyPdf = false;
    showMsg(res?.ok ? "已导入 Sip 书架，可双语精读" : res?.error || "导入失败", !res?.ok);
  });

  document.getElementById("btn-companion")?.addEventListener("click", async () => {
    const result = await sendBgMessage<{ ok: boolean; error?: string }>({
      type: "SIP_OPEN_COMPANION", tabId: sourceTabId, windowId: activeWindowId,
    }).catch(() => ({ ok: false, error: "无法连接扩展后台，请重试" }));
    if (result.ok) window.close();
    else showMsg(result.error || "无法打开此页的 Sip 伴读", true);
  });

  document.getElementById("btn-spotlight")?.addEventListener("click", async () => {
    await sendBgMessage({ type: "SIP_OPEN_SPOTLIGHT" });
    window.close();
  });

  document.getElementById("btn-auto-domain")?.addEventListener("click", async () => {
    const nextList = toggleDomainInList(tabState.host, settings.autoBilingualDomains);
    settings = { ...settings, autoBilingualDomains: nextList };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { autoBilingualDomains: nextList } });
    const nowAuto = matchesDomain(tabState.host, nextList);
    if (nowAuto && !tabState.bilingualActive) {
      await queryActiveTab({ type: "TOGGLE_BILINGUAL" });
      tabState.bilingualActive = true;
    }
    showMsg(nowAuto ? `已为 ${tabState.host} 开启自动双语` : `已取消 ${tabState.host} 自动双语`);
  });

  document.getElementById("btn-pause-domain")?.addEventListener("click", async () => {
    const nextList = toggleDomainInList(tabState.host, settings.disabledDomains);
    settings = { ...settings, disabledDomains: nextList };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { disabledDomains: nextList } });
    const nowDisabled = matchesDomain(tabState.host, nextList);
    showMsg(nowDisabled ? `已在 ${tabState.host} 暂停 Sip 扩展` : `已在 ${tabState.host} 恢复 Sip 扩展`);
  });

  document.getElementById("btn-bilingual")?.addEventListener("click", async () => {
    const res = await queryActiveTab({ type: "TOGGLE_BILINGUAL" });
    if (res && typeof res.active === "boolean") {
      tabState.bilingualActive = res.active;
      render();
    } else {
      showMsg("当前标签页不支持注入，请刷新网页后重试", true);
    }
  });

  app.querySelectorAll<HTMLButtonElement>("[data-dismode]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const mode = btn.dataset.dismode as BilingualDisplayMode;
      settings = { ...settings, bilingualDisplayMode: mode };
      await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { bilingualDisplayMode: mode } });
      const res = await queryActiveTab({ type: "SET_DISPLAY_MODE", mode });
      if (res && typeof res.active === "boolean") tabState.bilingualActive = res.active;
      render();
    });
  });

  app.querySelectorAll<HTMLButtonElement>("[data-style]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const style = btn.dataset.style as BilingualStyle;
      settings = { ...settings, bilingualStyle: style };
      await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { bilingualStyle: style } });
      await queryActiveTab({ type: "SET_BILINGUAL_STYLE", style });
      render();
    });
  });

  app.querySelectorAll<HTMLButtonElement>("[data-engine]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const translateEngine = btn.dataset.engine as TranslateEngine;
      settings = { ...settings, translateEngine };
      await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { translateEngine } });
      render();
    });
  });

  app.querySelectorAll<HTMLButtonElement>("[data-persona]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const translatePersona = btn.dataset.persona as TranslatePersona;
      settings = { ...settings, translatePersona };
      await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { translatePersona } });
      render();
    });
  });

  app.querySelectorAll<HTMLButtonElement>("[data-level]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const englishLevel = btn.dataset.level as EnglishLevel;
      settings = { ...settings, englishLevel };
      await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { englishLevel } });
      const res = await queryActiveTab({
        type: "SET_DIFFICULT_CONFIG",
        level: englishLevel,
        mode: settings.difficultMode,
      });
      if (typeof res?.count === "number") tabState.difficultHitCount = res.count;
      render();
    });
  });

  app.querySelectorAll<HTMLButtonElement>("[data-dmode]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const difficultMode = btn.dataset.dmode as DifficultMode;
      settings = { ...settings, difficultMode };
      await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { difficultMode } });
      const res = await queryActiveTab({
        type: "SET_DIFFICULT_CONFIG",
        level: settings.englishLevel,
        mode: difficultMode,
      });
      if (typeof res?.count === "number") tabState.difficultHitCount = res.count;
      render();
    });
  });

  document.getElementById("tog-vocab")?.addEventListener("change", async (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    settings = { ...settings, vocabHighlightEnabled: checked };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { vocabHighlightEnabled: checked } });
    const res = await queryActiveTab({ type: "REFRESH_VOCAB_HIGHLIGHTS" });
    if (typeof res?.count === "number") tabState.vocabHitCount = res.count;
    render();
  });

  document.getElementById("tog-shift")?.addEventListener("change", async (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    settings = { ...settings, shiftHoverParagraph: checked };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { shiftHoverParagraph: checked } });
    render();
  });

  const togglePill = document.querySelector<HTMLInputElement>("#tog-pill")!;
  const restorePill = document.querySelector<HTMLButtonElement>("#restore-pill");
  async function savePill(patch: Partial<Pick<ExtSettings, "showFloatingPill" | "hiddenPillDomains">>) {
    togglePill.disabled = true;
    if (restorePill) restorePill.disabled = true;
    const result = await sendBgMessage<{ ok: boolean; settings: ExtSettings }>({
      type: "SIP_SAVE_SETTINGS", patch,
    }).catch(() => null);
    pillSaveError = !result?.ok;
    if (result?.ok) settings = result.settings;
    render();
    document.getElementById("tog-pill")?.focus({ preventScroll: true });
  }
  togglePill.addEventListener("change", () => void savePill({ showFloatingPill: togglePill.checked }));
  restorePill?.addEventListener("click", () => void savePill({
    hiddenPillDomains: settings.hiddenPillDomains.filter((rule) => !hiddenRules.includes(rule)),
  }));

  document.getElementById("tog-input-tr")?.addEventListener("change", async (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    settings = { ...settings, inputTranslateEnabled: checked };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { inputTranslateEnabled: checked } });
    render();
  });

  document.getElementById("tog-hover")?.addEventListener("change", async (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    const hoverModifier = checked ? "alt" : "off";
    settings = { ...settings, hoverModifier };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { hoverModifier } });
    render();
  });

  document.getElementById("tog-yt")?.addEventListener("change", async (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    settings = { ...settings, youtubeDualSubEnabled: checked };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { youtubeDualSubEnabled: checked } });
    render();
  });

  document.getElementById("tog-wh")?.addEventListener("change", async (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    settings = { ...settings, webHighlightsEnabled: checked };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { webHighlightsEnabled: checked } });
    render();
  });

  document.getElementById("tog-img")?.addEventListener("change", async (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    settings = { ...settings, imageTranslateHover: checked };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { imageTranslateHover: checked } });
    render();
  });

  document.getElementById("tog-merge")?.addEventListener("change", async (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    settings = { ...settings, smartMergeCaptions: checked };
    await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { smartMergeCaptions: checked } });
    render();
  });

  document.getElementById("btn-clip")?.addEventListener("click", async () => {
    if (busyClip || sourceTabId === undefined) return;
    busyClip = true;
    feedbackMsg = "";
    render();
    const result = await sendBgMessage<ClipResult>({
      type: "SIP_CLIP_PAGE",
      tabId: sourceTabId,
      sourceUrl: tabState.url,
    }).catch(() => ({ ok: false, error: "无法连接扩展后台，请重试" }));
    busyClip = false;
    clipFailed = !result?.ok;
    if (clipFailed) {
      showMsg(result?.error || "剪藏失败，请重试", true);
    } else {
      window.close();
    }
  });
}

async function init(): Promise<void> {
  const api = getBrowserRuntime();
  const [st, cfg, tabs] = await Promise.all([
    sendBgMessage<BridgeStatus>({ type: "SIP_STATUS" }).catch(() => ({
      connected: false,
      bridgeUrl: "http://127.0.0.1:41937",
      error: "后台服务暂未就绪",
    })),
    sendBgMessage<ExtSettings>({ type: "SIP_GET_SETTINGS" }).catch(() => settings),
    api?.tabs?.query ? api.tabs.query({ active: true, currentWindow: true }) : Promise.resolve([]),
  ]);
  status = st;
  settings = { ...DEFAULT_EXT_SETTINGS, ...cfg };
  const activeTab = (tabs as Array<{ id?: number; url?: string; title?: string; windowId?: number }>)[0];
  sourceTabId = activeTab?.id;
  activeWindowId = activeTab?.windowId;
  const url = activeTab?.url ?? "";
  const title = activeTab?.title ?? "";
  const urlPdf = detectPdfOrArxivUrl(url);

  let ts: Record<string, unknown> | null = null;
  if (typeof activeTab?.id === "number" && api?.tabs?.sendMessage) {
    ts = (await api.tabs
      .sendMessage(activeTab.id, { type: "GET_TAB_STATE" })
      .catch(() => null)) as Record<string, unknown> | null;
  }
  tabState = {
    host: String(ts?.host ?? (url && /^https?:\/\//i.test(url) ? new URL(url).hostname : "")),
    url,
    title,
    bilingualActive: Boolean(ts?.bilingualActive),
    displayMode: (ts?.displayMode as BilingualDisplayMode) ?? settings.bilingualDisplayMode,
    vocabHighlightEnabled: Boolean(ts?.vocabHighlightEnabled ?? settings.vocabHighlightEnabled),
    vocabHitCount: Number(ts?.vocabHitCount ?? 0),
    difficultHitCount: Number(ts?.difficultHitCount ?? 0),
    isYouTube: Boolean(ts?.isYouTube),
    videoPlatform: (ts?.videoPlatform as string | null) ?? null,
    pdfInfo: (ts?.pdfInfo as PdfDetectResult | null) ?? urlPdf,
    isAutoDomain: Boolean(ts?.isAutoDomain),
    isDisabledDomain: Boolean(ts?.isDisabledDomain),
  };
  render();
}

if (location.search === "?files") filePage();
else void init();
