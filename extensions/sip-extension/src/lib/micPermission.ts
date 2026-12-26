/**
 * [INPUT]: 浏览器 Permissions API、getUserMedia 异常与当前运行上下文（侧栏 / 网页抽屉 / 扩展页）。
 * [OUTPUT]: 统一判定浏览器与系统级麦克风权限状态，根据 Safari 网站、系统与 Chrome 扩展的权限范围给出修复动作。
 * [POS]: 侧栏、抽屉、授权弹窗与设置页共用的麦克风权限诊断层。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export type MicPermissionState = "granted" | "prompt" | "denied" | "unknown";

export type MicErrorKind =
  | "sidepanel-prompt-needed"
  | "browser-denied"
  | "os-denied"
  | "no-device"
  | "device-busy"
  | "policy-blocked"
  | "unknown";

export type MicActionKind = "grant" | "open-chrome-settings" | "open-sidepanel" | "retry";

export interface MicErrorDiagnosis {
  kind: MicErrorKind;
  message: string;
  actionKind?: MicActionKind;
  actionLabel?: string;
}

export function isExtensionSidePanel(win?: Window | null): boolean {
  const target = win ?? (typeof window !== "undefined" ? window : null);
  const loc = target?.location;
  if (!loc) return false;
  return loc.protocol === "chrome-extension:" && /\/sidepanel\.html$/i.test(loc.pathname);
}

export async function queryMicPermission(
  nav?: Navigator | null,
): Promise<{ state: MicPermissionState; status: PermissionStatus | null }> {
  const target = nav ?? (typeof navigator !== "undefined" ? navigator : null);
  const query = target?.permissions?.query;
  if (typeof query !== "function") return { state: "unknown", status: null };
  try {
    const status = await query.call(target!.permissions, { name: "microphone" as PermissionName });
    const state: MicPermissionState =
      status.state === "granted" || status.state === "prompt" || status.state === "denied"
        ? status.state
        : "unknown";
    return { state, status };
  } catch {
    return { state: "unknown", status: null };
  }
}

export function osMicDeniedMessage(platform?: string): string {
  const p = platform ?? (typeof navigator !== "undefined" ? navigator.platform : "");
  if (/Mac/i.test(p)) {
    return "macOS 未允许 Chrome 使用麦克风：请打开「系统设置 → 隐私与安全性 → 麦克风」开启 Google Chrome 后重试。";
  }
  if (/Win/i.test(p)) {
    return "Windows 未允许 Chrome 使用麦克风：请打开「设置 → 隐私和安全性 → 麦克风」允许浏览器访问后重试。";
  }
  return "系统未允许浏览器使用麦克风，请在系统隐私设置中开启后重试。";
}

export function classifyMicError(
  err: unknown,
  opts: {
    permissionState: MicPermissionState;
    isSidePanel: boolean;
    isDrawer: boolean;
    platform?: string;
    safari?: boolean;
  },
): MicErrorDiagnosis {
  const name = err && typeof err === "object" && "name" in err ? String((err as { name?: unknown }).name ?? "") : "";
  const message =
    err && typeof err === "object" && "message" in err ? String((err as { message?: unknown }).message ?? "") : "";

  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return {
      kind: "no-device",
      message: "未检测到可用麦克风，请检查耳机或系统输入设备。",
      actionKind: "retry",
      actionLabel: "重试",
    };
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
    return {
      kind: "device-busy",
      message: "麦克风正被其他应用占用或暂时无响应，请关闭占用后重试。",
      actionKind: "retry",
      actionLabel: "重试",
    };
  }
  if (opts.safari && ["SecurityError", "NotAllowedError", "PermissionDeniedError"].includes(name)) {
    const system = /system/i.test(message) || opts.permissionState === "granted";
    return {
      kind: system ? "os-denied" : name === "SecurityError" ? "policy-blocked" : "browser-denied",
      message: system
        ? "在「系统设置 → 隐私与安全性 → 麦克风」允许 Safari 使用麦克风后重试。"
        : opts.isDrawer
          ? "请在 Safari 的「设置 → 网站 → 麦克风」允许当前网站，或在 Sip 弹窗中打开独立窗口。"
          : "请允许 Safari 使用麦克风，再点麦克风重试。也可以在已授权的网页中使用伴读。",
      actionKind: "retry",
      actionLabel: "重试",
    };
  }
  if (name === "SecurityError") {
    if (opts.isDrawer) {
      return {
        kind: "policy-blocked",
        message: "当前网页限制了麦克风访问，可在右侧 Sip 侧栏中使用语音输入。",
        actionKind: "open-sidepanel",
        actionLabel: "在侧栏打开",
      };
    }
    return {
      kind: "policy-blocked",
      message: "当前页面不支持访问麦克风。",
    };
  }
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    if (/system/i.test(message) || opts.permissionState === "granted") {
      return {
        kind: "os-denied",
        message: osMicDeniedMessage(opts.platform),
        actionKind: "retry",
        actionLabel: "重试",
      };
    }
    if (opts.permissionState === "denied") {
      return {
        kind: "browser-denied",
        message: "Chrome 已拦截 Sip 扩展的麦克风权限。",
        actionKind: "open-chrome-settings",
        actionLabel: "打开麦克风设置",
      };
    }
    if (opts.isSidePanel) {
      return {
        kind: "sidepanel-prompt-needed",
        message: "Chrome 侧栏无法直接弹出麦克风授权框，请在弹出的授权窗口中点击「允许」。",
        actionKind: "grant",
        actionLabel: "授权麦克风",
      };
    }
    return {
      kind: "unknown",
      message: "请允许此页面的麦克风权限后重试。",
      actionKind: "retry",
      actionLabel: "重试",
    };
  }
  return {
    kind: "unknown",
    message: err instanceof Error && err.message ? err.message : "无法访问麦克风，请检查权限或录音设备。",
    actionKind: "retry",
    actionLabel: "重试",
  };
}
