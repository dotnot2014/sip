/**
 * [INPUT]: 浏览器麦克风权限 API、getUserMedia 与扩展后台消息。
 * [OUTPUT]: 独立完成一次麦克风授权并自动回传侧栏、聚焦原窗口后关闭自身；拦截或系统拒绝时给出就近引导。
 * [POS]: Chrome MV3 扩展侧栏麦克风授权桥接页（unlisted extension page）。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { classifyMicError, queryMicPermission } from "../../lib/micPermission.ts";
import { sendBgMessage } from "../../lib/storage.ts";

type ViewState = "asking" | "prompt" | "granted" | "browser-denied" | "os-denied" | "error";

const app = document.getElementById("app")!;
let state: ViewState = "asking";
let busy = false;
let detail = "请在浏览器上方提示中点击「允许」。";
let autoAttempted = false;
let finished = false;
let permStatus: PermissionStatus | null = null;

const micIcon = `<svg width="24" height="24" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5"/></svg>`;
const checkIcon = `<svg width="24" height="24" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;

function render(): void {
  const badgeClass =
    state === "granted" ? "ok" : state === "browser-denied" || state === "os-denied" || state === "error" ? "err" : "asking";
  const badgeInner =
    state === "granted"
      ? checkIcon
      : state === "asking" || state === "prompt"
        ? micIcon
        : `<img src="/icon/48.png" alt="Sip" />`;

  const statusClass = state === "granted" ? "ok" : state === "browser-denied" || state === "os-denied" || state === "error" ? "err" : "";

  let actionsHtml = "";
  if (state === "asking" || state === "prompt") {
    actionsHtml = `
      <button type="button" class="mp-btn mp-btn-pri" id="btn-grant" ${busy ? "disabled" : ""}>
        ${busy ? `<span class="mp-spinner" aria-hidden="true"></span>正在请求授权…` : "授权麦克风"}
      </button>
      <button type="button" class="mp-btn" id="btn-close">暂不开启</button>
    `;
  } else if (state === "browser-denied") {
    actionsHtml = `
      <button type="button" class="mp-btn mp-btn-pri" id="btn-settings">打开 Chrome 麦克风设置</button>
      <button type="button" class="mp-btn" id="btn-recheck" ${busy ? "disabled" : ""}>我已允许，重新检测</button>
    `;
  } else if (state === "os-denied" || state === "error") {
    actionsHtml = `
      <button type="button" class="mp-btn mp-btn-pri" id="btn-recheck" ${busy ? "disabled" : ""}>重新检测</button>
      <button type="button" class="mp-btn" id="btn-close">关闭窗口</button>
    `;
  }

  app.innerHTML = `
    <main class="mp-card">
      <div class="mp-badge ${badgeClass}">${badgeInner}</div>
      <h1 class="mp-title">${state === "granted" ? "麦克风已开启" : "开启语音输入"}</h1>
      <p class="mp-desc">授权一次，之后在侧栏点麦克风即可直接说话。</p>
      <div class="mp-status ${statusClass}" role="status" id="mp-status"></div>
      ${actionsHtml ? `<div class="mp-actions">${actionsHtml}</div>` : ""}
      <div class="mp-foot">默认使用本机 Sip 识别，录音不离开电脑、不写入书库。</div>
    </main>
  `;
  const statusEl = app.querySelector<HTMLElement>("#mp-status");
  if (statusEl) statusEl.textContent = detail;

  app.querySelector("#btn-grant")?.addEventListener("click", () => {
    void attemptGrant(true);
  });
  app.querySelector("#btn-recheck")?.addEventListener("click", () => {
    void attemptGrant(true);
  });
  app.querySelector("#btn-settings")?.addEventListener("click", () => {
    void sendBgMessage({ type: "SIP_OPEN_MIC_SETTINGS" }).catch(() => {});
  });
  app.querySelector("#btn-close")?.addEventListener("click", () => {
    void notifyResult("dismissed");
    window.close();
  });
}

async function notifyResult(
  status: "granted" | "denied" | "os-denied" | "dismissed",
  message?: string,
): Promise<void> {
  try {
    await sendBgMessage({
      type: "SIP_MIC_PERMISSION_RESULT",
      status,
      ...(message ? { message } : {}),
    });
  } catch {
    // 后台或侧栏未接收时不阻断窗口关闭
  }
}

async function completeGrant(stream?: MediaStream): Promise<void> {
  stream?.getTracks().forEach((track) => track.stop());
  if (finished) return;
  finished = true;
  state = "granted";
  busy = false;
  detail = "已开启麦克风，正在返回侧栏…";
  render();
  await notifyResult("granted");
  window.setTimeout(() => {
    window.close();
  }, 420);
}

async function attemptGrant(fromUserClick: boolean): Promise<void> {
  if (busy || finished) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    state = "error";
    detail = "当前浏览器环境不支持麦克风录音，请更新 Chrome 后重试。";
    render();
    return;
  }
  busy = true;
  state = "asking";
  detail = "请在浏览器上方提示中点击「允许」。";
  render();

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    await completeGrant(stream);
  } catch (err) {
    busy = false;
    const { state: permissionState } = await queryMicPermission();
    const name = err && typeof err === "object" && "name" in err ? String((err as { name?: unknown }).name ?? "") : "";
    if (!fromUserClick && name === "NotAllowedError" && (permissionState === "prompt" || permissionState === "unknown")) {
      state = "prompt";
      detail = "点击下方按钮弹出浏览器授权提示。";
      render();
      return;
    }
    const diagnosis = classifyMicError(err, {
      permissionState,
      isSidePanel: false,
      isDrawer: false,
    });
    if (diagnosis.kind === "browser-denied") {
      state = "browser-denied";
      detail = diagnosis.message;
      render();
      void notifyResult("denied", diagnosis.message);
      return;
    }
    if (diagnosis.kind === "os-denied") {
      state = "os-denied";
      detail = diagnosis.message;
      render();
      void notifyResult("os-denied", diagnosis.message);
      return;
    }
    state = "error";
    detail = diagnosis.message;
    render();
  }
}

async function init(): Promise<void> {
  render();
  const { state: initialState, status } = await queryMicPermission();
  permStatus = status;
  if (permStatus) {
    permStatus.onchange = () => {
      if (finished) return;
      if (permStatus?.state === "granted") {
        void attemptGrant(false);
      } else if (permStatus?.state === "denied") {
        state = "browser-denied";
        detail = "Chrome 已拦截 Sip 扩展的麦克风权限。";
        render();
      } else if (permStatus?.state === "prompt" && state === "browser-denied") {
        state = "prompt";
        detail = "已恢复为待授权状态，点击下方按钮即可开启。";
        render();
      }
    };
  }

  if (initialState === "denied") {
    state = "browser-denied";
    detail = "Chrome 已拦截麦克风，请在设置中改为「允许」。";
    render();
    return;
  }

  const triggerAuto = () => {
    if (autoAttempted || finished) return;
    autoAttempted = true;
    void attemptGrant(false);
  };
  if (document.hasFocus()) {
    triggerAuto();
  } else {
    window.addEventListener("focus", triggerAuto, { once: true });
    window.setTimeout(triggerAuto, 150);
  }
}

void init();
