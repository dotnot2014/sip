/**
 * [INPUT]: desktopPlatform 统一系统识别。sipApi 仅在用户检查更新时取 Windows 正式版。depends on computed, signal, Storage from "nsh", openUrl from "nsh", nsh/updater (checkForPackage, checkForUpdate, downloadPackage, downloadUpdate, installAndRestart, installOnQuit, restartToPackage, runningPackage, shellInfo), resolvedUiLocale from ../utils/i18n, helpers from ../utils/updater, and PendingUpdateCache from ../utils/whatsNew
 * [OUTPUT]: exports UpdaterPhase, UpdaterSnapshot, availableUpdate, updaterState, autoDownloadUpdates, lastUpdateCheckedAt, skippedUpdateKey, updaterShellInfo, updaterRunningPkg, setUpdaterNotifier, hydrateUpdaterPrefs, startUpdaterLifecycle, stopUpdaterLifecycle, checkForUpdatesNow, downloadActiveUpdate, cancelUpdateDownload, restartToApplyUpdate, scheduleInstallOnQuit, skipCurrentUpdate, setAutoDownloadUpdates, and openUpdateDownloadPage
 * [POS]: Global singleton auto-updater state machine decoupled from UI mount lifecycle; enforces NSH single-flight lock, 6-hour periodic quiet checks, opt-in background downloads (local fork defaults off via localAutoDownload so official OTA never silently overwrites local builds), installOnQuit staging, speed/ETA telemetry, and Skip-This-Version persistence
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sipApi } from "../api/client";
import { computed, openUrl, signal, Storage } from "nsh";
import { isWindowsPlatform } from "../utils/desktopPlatform";
import {
  checkForPackage,
  checkForUpdate,
  downloadPackage,
  downloadUpdate,
  installAndRestart,
  installOnQuit,
  restartToPackage,
  runningPackage,
  shellInfo,
  type RunningPackage,
  type ShellInfo,
} from "nsh/updater";
import { resolvedUiLocale } from "../utils/i18n";
import {
  classifyUpdateError,
  createTransferMeter,
  defaultBetaChannel,
  formatUpdateProgressText,
  isAbortError,
  isNotFoundError,
  resolveAvailableUpdate,
  resolveWindowsRelease,
  resolveUpdateChannel,
  SIP_RELEASES_URL,
  updateVersionKey,
  type ClassifiedUpdateError,
  type ResolvedUpdate,
} from "../utils/updater";
import type { PendingUpdateCache } from "../utils/whatsNew";

const UPDATER_PREFS_KEY = "sip.updater.prefs.v1";
const WHATS_NEW_PENDING_KEY = "sip.whatsNew.pendingUpdate.v1";

/** Periodic quiet recheck interval for long-running desktop sessions (6 hours). */
export const UPDATER_RECHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export type UpdaterPhase =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "ready"
  | "scheduled"
  | "up_to_date"
  | "error";

export interface UpdaterSnapshot {
  phase: UpdaterPhase;
  update: ResolvedUpdate | null;
  pct: number;
  received: number;
  total: number | null;
  speedBps: number;
  etaSeconds: number | null;
  progressText: string;
  upToDateMessage: string;
  error: ClassifiedUpdateError | null;
  /** True when the user explicitly initiated a manual check or download. */
  userInitiated: boolean;
}

interface PersistedUpdaterPrefs {
  autoDownload?: boolean;
  /** 本地修改版专用：只有用户在本版里主动打开过，才自动后台下载官方更新。 */
  localAutoDownload?: boolean;
  betaChannel?: boolean;
  skippedKey?: string | null;
  lastCheckedAt?: number | null;
}

const INITIAL_SNAPSHOT: UpdaterSnapshot = {
  phase: "idle",
  update: null,
  pct: 0,
  received: 0,
  total: null,
  speedBps: 0,
  etaSeconds: null,
  progressText: "",
  upToDateMessage: "",
  error: null,
  userInitiated: false,
};

export const updaterState = signal<UpdaterSnapshot>(INITIAL_SNAPSHOT);
// 本地修改版默认不自动下载官方更新，避免退出时被官方包覆盖。
export const autoDownloadUpdates = signal<boolean>(false);
export const betaChannelEnabled = signal<boolean>(defaultBetaChannel(updaterShellInfo().version));
export const lastUpdateCheckedAt = signal<number | null>(null);
export const skippedUpdateKey = signal<string | null>(null);
let hasExplicitBetaPref = false;

/**
 * Backward-compatible reactive view of the currently actionable update
 * (available, downloading, ready, or scheduled for quit).
 */
export const availableUpdate = computed<ResolvedUpdate | null>(() => {
  const st = updaterState();
  if (
    st.update &&
    (st.phase === "available" ||
      st.phase === "downloading" ||
      st.phase === "ready" ||
      st.phase === "scheduled")
  ) {
    return st.update;
  }
  return null;
});

type NotifyFn = (msg: string, tone?: "info" | "error") => void;
let notifySink: NotifyFn = () => {};

/** Registers the app's global toast notifier without introducing a circular store import. */
export function setUpdaterNotifier(fn: NotifyFn): void {
  notifySink = fn;
}

export function updaterShellInfo(): ShellInfo {
  try {
    return shellInfo();
  } catch {
    return { version: "0.4.0", build: 20, nshVersion: "0.10.0", packages: false };
  }
}

export function updaterRunningPkg(): RunningPackage | null {
  try {
    return runningPackage();
  } catch {
    return null;
  }
}

// ── Single-Flight Concurrency & Timer Guards ─────────────────────────────────
let inFlightOp: Promise<void> | null = null;
let activeDownloadAbort: AbortController | null = null;
let recheckTimer: ReturnType<typeof setInterval> | null = null;
let prefsHydrated = false;

function persistPrefs(): void {
  const payload: PersistedUpdaterPrefs = {
    autoDownload: autoDownloadUpdates(),
    localAutoDownload: autoDownloadUpdates(),
    ...(hasExplicitBetaPref ? { betaChannel: betaChannelEnabled() } : {}),
    skippedKey: skippedUpdateKey(),
    lastCheckedAt: lastUpdateCheckedAt(),
  };
  try {
    void Storage.setItem(UPDATER_PREFS_KEY, JSON.stringify(payload)).catch(() => {});
  } catch {
    // Headless test environments may not expose Storage.
  }
}

export async function hydrateUpdaterPrefs(): Promise<void> {
  if (prefsHydrated) return;
  prefsHydrated = true;
  try {
    const raw = await Storage.getItem(UPDATER_PREFS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as PersistedUpdaterPrefs;
    if (!parsed || typeof parsed !== "object") return;
    if (typeof parsed.localAutoDownload === "boolean") {
      autoDownloadUpdates.set(parsed.localAutoDownload);
    }
    if (typeof parsed.betaChannel === "boolean") {
      hasExplicitBetaPref = true;
      betaChannelEnabled.set(parsed.betaChannel);
    }
    if (typeof parsed.skippedKey === "string" || parsed.skippedKey === null) {
      skippedUpdateKey.set(parsed.skippedKey ?? null);
    }
    if (typeof parsed.lastCheckedAt === "number" && Number.isFinite(parsed.lastCheckedAt)) {
      lastUpdateCheckedAt.set(parsed.lastCheckedAt);
    }
  } catch {
    // Ignore corrupt payloads or headless environments without Storage.
  }
}

async function cachePendingNotes(update: ResolvedUpdate): Promise<void> {
  try {
    const payload: PendingUpdateCache =
      update.kind === "pkg"
        ? {
            version: update.version,
            build: update.build,
            kind: "pkg",
            notes: update.notes,
            savedAt: Date.now(),
          }
        : {
            version: update.version,
            kind: "app",
            notes: update.notes,
            url: update.url,
            savedAt: Date.now(),
          };
    await Storage.setItem(WHATS_NEW_PENDING_KEY, JSON.stringify(payload));
  } catch {
    // Best-effort cache before restart
  }
}

export const isWindowsDesktop = isWindowsPlatform;

function canSelfInstall(update: ResolvedUpdate): boolean {
  return update.kind === "pkg" || update.canInstall;
}

/**
 * Starts the background updater lifecycle: hydrates persisted preferences, runs a
 * quiet startup check, and schedules 6-hour periodic rechecks for long sessions.
 */
export async function startUpdaterLifecycle(): Promise<void> {
  if (isWindowsDesktop()) return;
  await hydrateUpdaterPrefs();
  void checkForUpdatesNow({ quiet: true });
  if (!recheckTimer) {
    recheckTimer = setInterval(() => {
      const phase = updaterState().phase;
      // Do not disturb an active download or an already-staged update.
      if (phase === "downloading" || phase === "ready" || phase === "scheduled") return;
      void checkForUpdatesNow({ quiet: true });
    }, UPDATER_RECHECK_INTERVAL_MS);
  }
}

export function stopUpdaterLifecycle(): void {
  if (recheckTimer) {
    clearInterval(recheckTimer);
    recheckTimer = null;
  }
}

/**
 * Checks for native shell or OTA package updates using NSH's single-flight guarantee.
 * - `quiet: true` respects Skip-This-Version, suppresses network errors, and auto-downloads
 *   + stages `installOnQuit()` when `autoDownloadUpdates()` is enabled.
 * - `quiet: false` (user-initiated) ignores Skip-This-Version and surfaces exact status.
 */
export async function checkForUpdatesNow(options?: { quiet?: boolean }): Promise<void> {
  const quiet = Boolean(options?.quiet);

  const windows = isWindowsDesktop();
  if (windows && quiet) return;

  // If a download or staged update is already active, keep it intact rather than colliding.
  const cur = updaterState();
  if (cur.phase === "downloading") {
    if (!quiet) {
      notifySink("正在后台下载更新，请稍候…");
    }
    return;
  }
  if (cur.phase === "ready" || cur.phase === "scheduled") {
    if (!quiet && cur.update) {
      notifySink(`v${cur.update.version} 已下载就绪，可随时重启生效`);
    }
    return;
  }

  if (inFlightOp) {
    return inFlightOp;
  }

  const run = (async () => {
    await hydrateUpdaterPrefs();
    const prevUpdate = updaterState().update;
    if (!quiet) {
      updaterState.set({
        ...INITIAL_SNAPSHOT,
        phase: "checking",
        update: prevUpdate,
        userInitiated: true,
      });
    }

    try {
      const loc = resolvedUiLocale();
      const channel = resolveUpdateChannel(betaChannelEnabled());
      const found = windows
        ? resolveWindowsRelease(shellInfo().version || updaterRunningPkg()?.version || "", await sipApi.latestWindowsRelease())
        : await resolveAvailableUpdate({
        checkApp: async () => {
          try {
            return await checkForUpdate({ locale: loc, ...(channel ? { channel } : {}) });
          } catch (err) {
            // If the Beta channel has not published a prerelease tag yet, degrade gracefully to stable.
            if (channel && isNotFoundError(err)) {
              return checkForUpdate({ locale: loc });
            }
            throw err;
          }
        },
        checkPkg: () => checkForPackage({ locale: loc }),
      });

      const checkedAt = Date.now();
      lastUpdateCheckedAt.set(checkedAt);
      persistPrefs();

      if (!found) {
        if (!quiet) {
          const shell = updaterShellInfo();
          updaterState.set({
            ...INITIAL_SNAPSHOT,
            phase: "up_to_date",
            upToDateMessage: windows ? "当前已是最新正式版。" : shell.packages
              ? channel
                ? "当前已是最新版本（暂无新的 Beta 抢先体验版）。"
                : "当前已是最新版本。"
              : "本地开发模式下请使用安装版检查更新。",
            userInitiated: true,
          });
        } else {
          updaterState.set(INITIAL_SNAPSHOT);
        }
        return;
      }

      const key = updateVersionKey(found);
      if (quiet && skippedUpdateKey() === key) {
        return;
      }

      // Manual check clears a prior skip on this version if the user explicitly checked.
      if (!quiet && skippedUpdateKey() === key) {
        skippedUpdateKey.set(null);
        persistPrefs();
      }

      updaterState.set({
        ...INITIAL_SNAPSHOT,
        phase: "available",
        update: found,
        total: found.kind === "pkg" ? (found.size ?? null) : null,
        userInitiated: !quiet,
      });

      // Quiet zero-friction background download + installOnQuit staging.
      if (quiet && autoDownloadUpdates() && canSelfInstall(found)) {
        // Release inFlightOp before handing off to downloadActiveUpdate.
        inFlightOp = null;
        await downloadActiveUpdate({ silent: true });
      }
    } catch (err) {
      if (!quiet) {
        updaterState.set({
          ...INITIAL_SNAPSHOT,
          phase: "error",
          update: windows ? null : prevUpdate,
          error: classifyUpdateError(err),
          userInitiated: true,
        });
      }
    }
  })();

  inFlightOp = run;
  try {
    await run;
  } finally {
    if (inFlightOp === run) {
      inFlightOp = null;
    }
  }
}

/**
 * Downloads the discovered update in the global store (survives page navigation).
 * Supports HTTP Range resume, smoothed speed/ETA telemetry, AbortController cancellation,
 * and automatic `installOnQuit()` staging when downloaded silently or with auto-download on.
 */
export async function downloadActiveUpdate(options?: { silent?: boolean }): Promise<void> {
  const silent = Boolean(options?.silent);
  const cur = updaterState();
  const target = cur.update;
  if (!target) return;

  if (cur.phase === "downloading") return;
  if (cur.phase === "ready" || cur.phase === "scheduled") return;

  if (!canSelfInstall(target)) {
    if (!silent) {
      void openUrl(target.kind === "app" && target.url ? target.url : SIP_RELEASES_URL);
    }
    return;
  }

  if (inFlightOp) {
    return inFlightOp;
  }

  const run = (async () => {
    const meter = createTransferMeter();
    const initialTotal = target.kind === "pkg" ? (target.size ?? null) : null;
    const initialProgress = formatUpdateProgressText(0, initialTotal);

    updaterState.set({
      ...INITIAL_SNAPSHOT,
      phase: "downloading",
      update: target,
      pct: 0,
      received: 0,
      total: initialTotal,
      progressText: initialProgress.text,
      userInitiated: !silent,
    });

    try {
      if (target.kind === "pkg") {
        await downloadPackage((p) => {
          const total = p.total ?? target.size ?? null;
          const metrics = meter.sample(p.received, total);
          const { pct, text } = formatUpdateProgressText(p.received, total, metrics);
          updaterState.set({
            ...updaterState(),
            phase: "downloading",
            update: target,
            pct,
            received: p.received,
            total,
            speedBps: metrics.speedBps,
            etaSeconds: metrics.etaSeconds,
            progressText: text,
          });
        });

        await cachePendingNotes(target);
        // NSH automatically loads a verified .nshpkg on the app's next start.
        const nextPhase: UpdaterPhase = silent || autoDownloadUpdates() ? "scheduled" : "ready";
        updaterState.set({
          ...INITIAL_SNAPSHOT,
          phase: nextPhase,
          update: target,
          pct: 100,
          total: target.size ?? null,
          received: target.size ?? 0,
          progressText:
            nextPhase === "scheduled"
              ? "增量热更新已就绪：下次启动自动生效，也可立即重启"
              : "增量热更新已下载并验签，重启后立即生效",
          userInitiated: !silent,
        });
        if (!silent) {
          notifySink(`v${target.version} 增量包已就绪，点击「立即重启生效」或下次启动自动生效`);
        }
        return;
      }

      // Native app update (supports zstd binary delta + AbortController cancel + installOnQuit)
      const controller = new AbortController();
      activeDownloadAbort = controller;
      try {
        await downloadUpdate(
          (p) => {
            const total = p.total ?? null;
            const metrics = meter.sample(p.received, total);
            const { pct, text } = formatUpdateProgressText(p.received, total, metrics);
            updaterState.set({
              ...updaterState(),
              phase: "downloading",
              update: target,
              pct,
              received: p.received,
              total,
              speedBps: metrics.speedBps,
              etaSeconds: metrics.etaSeconds,
              progressText: text,
            });
          },
          { signal: controller.signal },
        );
      } finally {
        if (activeDownloadAbort === controller) {
          activeDownloadAbort = null;
        }
      }

      await cachePendingNotes(target);

      // Arm installOnQuit automatically for zero-friction background updates.
      let stagedOnQuit = false;
      if (silent || autoDownloadUpdates()) {
        try {
          await installOnQuit();
          stagedOnQuit = true;
        } catch {
          stagedOnQuit = false;
        }
      }

      updaterState.set({
        ...INITIAL_SNAPSHOT,
        phase: stagedOnQuit ? "scheduled" : "ready",
        update: target,
        pct: 100,
        progressText: stagedOnQuit
          ? "新版已校验就绪：退出 Sip 时自动完成安装，也可立即重启"
          : "新版安装包已就绪，点击「立即重启生效」完成升级",
        userInitiated: !silent,
      });

      if (!silent) {
        notifySink(
          stagedOnQuit
            ? `v${target.version} 已就绪，退出时将自动安装，或随时点击立即重启`
            : `v${target.version} 已就绪，点击「立即重启生效」完成升级`,
        );
      }
    } catch (err) {
      if (isAbortError(err)) {
        updaterState.set({
          ...INITIAL_SNAPSHOT,
          phase: "available",
          update: target,
          total: initialTotal,
          userInitiated: !silent,
        });
        if (!silent) {
          notifySink("已取消更新下载");
        }
        return;
      }

      if (silent) {
        // Silent background download failure falls back calmly to "available" so user can retry manually.
        updaterState.set({
          ...INITIAL_SNAPSHOT,
          phase: "available",
          update: target,
          total: initialTotal,
          userInitiated: false,
        });
        return;
      }

      updaterState.set({
        ...INITIAL_SNAPSHOT,
        phase: "error",
        update: target,
        error: classifyUpdateError(err),
        userInitiated: true,
      });
    }
  })();

  inFlightOp = run;
  try {
    await run;
  } finally {
    if (inFlightOp === run) {
      inFlightOp = null;
    }
  }
}

export function cancelUpdateDownload(): void {
  if (!activeDownloadAbort) return;
  activeDownloadAbort.abort();
  activeDownloadAbort = null;
}

/** Installs the downloaded update and relaunches Sip immediately. */
export async function restartToApplyUpdate(): Promise<void> {
  const cur = updaterState();
  const target = cur.update;
  if (!target) return;
  if (cur.phase !== "ready" && cur.phase !== "scheduled") return;

  try {
    await cachePendingNotes(target);
    if (target.kind === "pkg") {
      await restartToPackage();
    } else {
      await installAndRestart();
    }
  } catch (err) {
    updaterState.set({
      ...cur,
      phase: "error",
      error: classifyUpdateError(err),
      userInitiated: true,
    });
    notifySink(`重启更新失败：${classifyUpdateError(err).title}`, "error");
  }
}

/** Arms silent installation on app quit without interrupting the user's current session. */
export async function scheduleInstallOnQuit(): Promise<void> {
  const cur = updaterState();
  const target = cur.update;
  if (!target || (cur.phase !== "ready" && cur.phase !== "scheduled")) return;

  try {
    await cachePendingNotes(target);
    if (target.kind === "app") {
      await installOnQuit();
    }
    updaterState.set({
      ...cur,
      phase: "scheduled",
      progressText:
        target.kind === "pkg"
          ? "增量热更新已就绪：下次启动自动生效，也可立即重启"
          : "已设为退出时自动安装，不打断当前阅读",
    });
    notifySink(`已安排在退出 Sip 时自动安装 v${target.version}`);
  } catch (err) {
    updaterState.set({
      ...cur,
      phase: "error",
      error: classifyUpdateError(err),
      userInitiated: true,
    });
    notifySink(`安排退出安装失败：${classifyUpdateError(err).title}`, "error");
  }
}

/** Skips the currently offered version so quiet checks and sidebar badges stop nagging. */
export function skipCurrentUpdate(): void {
  const target = updaterState().update;
  if (!target) return;
  const key = updateVersionKey(target);
  skippedUpdateKey.set(key);
  persistPrefs();
  updaterState.set(INITIAL_SNAPSHOT);
  notifySink(`已跳过 v${target.version}，后续有更新版本时会再提醒`);
}

export function setAutoDownloadUpdates(enabled: boolean): void {
  autoDownloadUpdates.set(enabled);
  persistPrefs();
  notifySink(
    enabled
      ? "已开启自动后台下载，更新将在退出时静默安装"
      : "已关闭自动后台下载，发现更新时将仅提示",
  );
  // If user just enabled auto-download while an update is waiting, start silently right away.
  const cur = updaterState();
  if (enabled && cur.phase === "available" && cur.update && canSelfInstall(cur.update)) {
    void downloadActiveUpdate({ silent: true });
  }
}

export function setBetaChannelEnabled(enabled: boolean): void {
  hasExplicitBetaPref = true;
  betaChannelEnabled.set(enabled);
  persistPrefs();
  notifySink(
    enabled
      ? "已切换至抢先体验（Beta）更新频道，正在检查更新…"
      : "已切回正式版（Stable）更新频道",
  );
  if (enabled) {
    void checkForUpdatesNow({ quiet: false });
  }
}

export function openUpdateDownloadPage(): void {
  const target = updaterState().update;
  const url = target?.kind === "app" && target.url ? target.url : SIP_RELEASES_URL;
  void openUrl(url);
}
