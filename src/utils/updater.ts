/**
 * [INPUT]: depends on AppUpdate and PackageUpdate types from "nsh/updater"
 * [OUTPUT]: shouldAutoDownload 核对偏好与跳过记录。createUpdateProgress 合并连续下载进度。resolveWindowsRelease 比较数字版本并构造固定站点的 ZIP 下载地址。exports SIP_RELEASES_URL, BETA_UPDATE_CHANNEL, ResolvedUpdate, ClassifiedUpdateError, TransferMeter, isPrereleaseVersion, defaultBetaChannel, resolveUpdateChannel, isNotFoundError, resolveAvailableUpdate (native shell update prioritized over TSX hot-package without swallowing errors), updateVersionKey, createTransferMeter, formatUpdateBytes, formatUpdateSpeed, formatEtaSeconds, formatUpdateProgressText, formatLastChecked, classifyUpdateError, and isAbortError
 * [POS]: Pure updater orchestration, channel resolution, transfer speed/ETA smoothing, and error classification helpers shared by store/updater, SettingsAboutPanel, Sidebar, and tests
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { AppUpdate, PackageUpdate } from "nsh/updater";

export const SIP_RELEASES_URL = "https://github.com/joeseesun/sip/releases/latest";
export const BETA_UPDATE_CHANNEL = "beta";

/** Semver prerelease versions carry a hyphen suffix (e.g. `0.4.1-beta.1`). */
export function isPrereleaseVersion(version: string | null | undefined): boolean {
  return typeof version === "string" && version.includes("-");
}

/** Users who installed a prerelease build track the beta channel by default; stable builds do not. */
export function defaultBetaChannel(version: string | null | undefined): boolean {
  return isPrereleaseVersion(version);
}

/** Maps the beta toggle to the NSH updater channel name (`undefined` uses default stable source). */
export function resolveUpdateChannel(betaEnabled: boolean): string | undefined {
  return betaEnabled ? BETA_UPDATE_CHANNEL : undefined;
}

export type ResolvedUpdate =
  | {
      kind: "app";
      version: string;
      notes?: string | null;
      url: string;
      canInstall: boolean;
      shell: boolean;
    }
  | {
      kind: "pkg";
      version: string;
      build: number;
      notes?: string | null;
      size?: number | null;
    };

export function resolveWindowsRelease(
  current: string,
  latest: { version: string; size: number }
): ResolvedUpdate | null {
  const installed = /^v?(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?(?:\+[\w.-]+)?$/.exec(current);
  const release = /^(\d+)\.(\d+)\.(\d+)$/.exec(latest.version);
  if (!installed || !release || !Number.isSafeInteger(latest.size) || latest.size <= 0) {
    throw new Error("无法核实 Windows 版本信息，请稍后重试。");
  }
  const change = [1, 2, 3].map((i) => Number(release[i]) - Number(installed[i])).find((n) => n !== 0);
  if (change === undefined ? !installed[4] : change < 0) return null;
  const version = latest.version;
  return {
    kind: "app", version, shell: false, canInstall: false,
    url: `https://github.com/joeseesun/sip/releases/download/v${version}/Sip-${version}-windows-x86_64.zip`,
    notes: `Windows x64 · ${formatUpdateBytes(latest.size)}。下载后退出 Sip，解压到新文件夹并启动 Sip.exe。`,
  };
}

export interface ResolveUpdateDeps {
  checkApp: () => Promise<AppUpdate | null>;
  checkPkg: () => Promise<PackageUpdate | null>;
}

export interface ClassifiedUpdateError {
  raw: string;
  title: string;
  hint: string;
  canRetry: boolean;
}

export interface TransferSample {
  speedBps: number;
  etaSeconds: number | null;
}

export interface TransferMeter {
  sample(received: number, total?: number | null, nowMs?: number): TransferSample;
  reset(): void;
}

/**
 * Always prefer a native app shell update (zstd binary diff + Rust backend) over a
 * TSX-only hot-package so users on older shells never get stuck on mismatched native
 * kernels. Surfaces network/signature failures instead of falsely reporting up-to-date.
 */
export async function resolveAvailableUpdate(
  deps: ResolveUpdateDeps,
): Promise<ResolvedUpdate | null> {
  let appErr: unknown = null;
  let pkgErr: unknown = null;

  try {
    const app = await deps.checkApp();
    if (app) {
      return {
        kind: "app",
        version: app.version,
        notes: app.notes,
        url: app.url,
        canInstall: app.canInstall,
        shell: Boolean(app.shell),
      };
    }
  } catch (err) {
    appErr = err;
  }

  try {
    const pkg = await deps.checkPkg();
    if (pkg) {
      return {
        kind: "pkg",
        version: pkg.version,
        build: pkg.build,
        notes: pkg.notes,
        size: pkg.size ?? null,
      };
    }
  } catch (err) {
    pkgErr = err;
  }

  if (appErr || pkgErr) {
    throw appErr ?? pkgErr;
  }

  return null;
}

/** Stable identifier for "Skip This Version" and deduplication across restarts. */
export function updateVersionKey(update: ResolvedUpdate): string {
  if (update.kind === "pkg") {
    return `pkg:${update.version}#${update.build}`;
  }
  return `app:${update.version}`;
}

/** 跳过的版本允许手动查看，下载仍需明确点击。 */
export function shouldAutoDownload(update: ResolvedUpdate, enabled: boolean, skipped: string | null): boolean {
  return enabled && (update.kind === "pkg" || update.canInstall) && updateVersionKey(update) !== skipped;
}

/** 进度按时间合并。首次收包、差分回退和传输结束立即刷新。 */
export function createUpdateProgress() {
  const meter = createTransferMeter();
  let lastAt = -Infinity;
  let lastBytes = -1;
  let lastTotal: number | null = null;
  return (received: number, total: number | null, now = Date.now()) => {
    if (lastTotal === total && lastBytes === received) return null;
    const completed = total !== null && total > 0 && received >= total;
    if (!completed && total === lastTotal && received > lastBytes && now >= lastAt && now - lastAt < 200) {
      return null;
    }
    if (total !== lastTotal || received < lastBytes) meter.reset();
    lastAt = now;
    lastBytes = received;
    lastTotal = total;
    const metrics = meter.sample(received, total, now);
    const { pct, text } = formatUpdateProgressText(received, total, metrics);
    return { received, total, ...metrics, pct, progressText: text };
  };
}

/**
 * Smoothed exponential-moving-average transfer speed & ETA calculator.
 * Avoids jittery UI numbers when progress chunks arrive in uneven bursts.
 */
export function createTransferMeter(): TransferMeter {
  let lastBytes = 0;
  let lastTime = 0;
  let emaBps = 0;

  return {
    sample(received: number, total?: number | null, nowMs: number = Date.now()): TransferSample {
      const safeReceived = Math.max(0, Number.isFinite(received) ? received : 0);
      if (lastTime === 0 || safeReceived < lastBytes) {
        lastBytes = safeReceived;
        lastTime = nowMs;
        emaBps = 0;
        return { speedBps: 0, etaSeconds: null };
      }

      const dtMs = nowMs - lastTime;
      const dBytes = safeReceived - lastBytes;
      if (dtMs >= 200 && dBytes > 0) {
        const instantBps = (dBytes * 1000) / dtMs;
        emaBps = emaBps > 0 ? emaBps * 0.65 + instantBps * 0.35 : instantBps;
        lastBytes = safeReceived;
        lastTime = nowMs;
      }

      const safeTotal = total && Number.isFinite(total) && total > 0 ? total : 0;
      let etaSeconds: number | null = null;
      if (safeTotal > safeReceived && emaBps > 1024) {
        etaSeconds = Math.max(1, Math.ceil((safeTotal - safeReceived) / emaBps));
      }

      return { speedBps: emaBps, etaSeconds };
    },
    reset() {
      lastBytes = 0;
      lastTime = 0;
      emaBps = 0;
    },
  };
}

export function formatUpdateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

export function formatUpdateSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps < 1024) return "";
  if (bps >= 1024 * 1024) {
    return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  return `${Math.round(bps / 1024)} KB/s`;
}

export function formatEtaSeconds(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return `剩余 ${Math.ceil(seconds)} 秒`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.ceil(seconds % 60);
  if (secs === 0 || mins >= 10) return `剩余约 ${mins} 分钟`;
  return `剩余 ${mins} 分 ${secs} 秒`;
}

export function formatUpdateProgressText(
  received: number,
  total?: number | null,
  metrics?: { speedBps?: number; etaSeconds?: number | null },
): { pct: number; text: string } {
  const safeReceived = Math.max(0, Number.isFinite(received) ? received : 0);
  const safeTotal = total && Number.isFinite(total) && total > 0 ? total : 0;
  const speedText = metrics?.speedBps ? formatUpdateSpeed(metrics.speedBps) : "";
  const etaText = formatEtaSeconds(metrics?.etaSeconds);
  const suffixParts = [speedText, etaText].filter(Boolean);
  const suffix = suffixParts.length > 0 ? ` · ${suffixParts.join(" · ")}` : "";

  if (safeTotal > 0) {
    const pct = Math.max(0, Math.min(100, Math.round((safeReceived / safeTotal) * 100)));
    return {
      pct,
      text: `正在下载并校验… ${pct}%（${formatUpdateBytes(safeReceived)} / ${formatUpdateBytes(safeTotal)}）${suffix}`,
    };
  }
  if (safeReceived > 0) {
    return {
      pct: 0,
      text: `正在下载并校验… 已接收 ${formatUpdateBytes(safeReceived)}${suffix}`,
    };
  }
  return {
    pct: 0,
    text: "正在连接 GitHub Releases 获取增量更新…",
  };
}

export function formatLastChecked(ts: number | null | undefined, nowMs: number = Date.now()): string {
  if (ts == null || !Number.isFinite(ts) || ts <= 0) return "尚未检查";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay} 天前`;
}

export function classifyUpdateError(err: unknown): ClassifiedUpdateError {
  const raw = String(err instanceof Error ? err.message : err ?? "未知错误").trim();
  const lower = raw.toLowerCase();

  if (
    lower.includes("signature") ||
    lower.includes("sha256") ||
    lower.includes("sha-256") ||
    lower.includes("digest") ||
    lower.includes("refused") ||
    lower.includes("verify")
  ) {
    return {
      raw,
      title: "更新包签名或完整性校验未通过",
      hint: "为保障安全已自动丢弃该文件。请稍后重试，或前往 GitHub Releases 手动下载官方公证版本。",
      canRetry: true,
    };
  }

  if (
    lower.includes("permission") ||
    lower.includes("read-only") ||
    lower.includes("readonly") ||
    lower.includes("eacces") ||
    lower.includes("eperm") ||
    lower.includes("cannot replace")
  ) {
    return {
      raw,
      title: "当前安装目录无法写入",
      hint: "请确认已将 Sip 拖入「应用程序（Applications）」文件夹后再更新，或前往 GitHub 手动覆盖安装。",
      canRetry: false,
    };
  }

  if (
    lower.includes("in progress") ||
    lower.includes("already") ||
    lower.includes("busy")
  ) {
    return {
      raw,
      title: "更新任务正在后台进行中",
      hint: "请稍候片刻等待当前检查或下载完成。",
      canRetry: true,
    };
  }

  if (
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("tls") ||
    lower.includes("ssl") ||
    lower.includes("dns") ||
    lower.includes("connect") ||
    lower.includes("network") ||
    lower.includes("reset") ||
    lower.includes("eof") ||
    lower.includes("404") ||
    lower.includes("502") ||
    lower.includes("503") ||
    lower.includes("http")
  ) {
    return {
      raw,
      title: "连接 GitHub Releases 失败",
      hint: "已下载分片已保留并支持断点续传。可检查「网络与通用」代理设置后点击重试，或前往 GitHub 手动下载。",
      canRetry: true,
    };
  }

  return {
    raw,
    title: "更新过程中遇到异常",
    hint: "可点击重试（支持断点续传），或前往 GitHub Releases 手动下载安装包。",
    canRetry: true,
  };
}

/** Detects HTTP 404 / Not Found errors (used to handle an uninitialized Beta channel gracefully). */
export function isNotFoundError(err: unknown): boolean {
  if (!err) return false;
  const msg = String(err instanceof Error ? err.message : err).toLowerCase();
  return msg.includes("404") || msg.includes("not found");
}

export function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === "object") {
    const rec = err as { name?: unknown; code?: unknown };
    if (rec.name === "AbortError" || rec.code === "ABORT_ERR") return true;
  }
  const msg = String(err);
  return msg.includes("AbortError") || msg.includes("ABORT_ERR");
}
