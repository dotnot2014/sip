/**
 * [INPUT]: 使用 nsh 的 mount、effect、桌面窗口、显示器列表与应用事件。用 windowPlacementGuard 守护窗口位置，事件经 sipApi 记到数据目录 logs/window-placement.log。appIcons 恢复本机图标。使用 nsh 的 mount、桌面窗口与应用事件。按 os.platform 区分平台。窗口承载 SipShell。通过 sipApi 关闭预热连接。
 * [OUTPUT]: 显示器休眠唤醒或短暂断开后，把被系统挪动或改尺寸的窗口放回原处。挂载主窗口。macOS 关窗时隐藏，收到重开事件时聚焦原窗口。退出应用时清理本机 Agent。
 * [POS]: Application entry module referenced by nsh.json
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, mount } from "nsh";
import { Application, displays, Window, type WindowRef } from "nsh/desktop";
import { platform } from "os";
import { sipApi } from "./src/api/client";
import { updateIcons } from "./src/store/appIcons";
import { SipShell } from "./src/components/SipShell";
import { createPlacementGuard, displaysKey, type Rect } from "./src/utils/windowPlacementGuard";

const os = platform();
const isMac = os === "macos";
let mainWindow: WindowRef | undefined;

if (isMac) {
  Application.on("reopen", () => mainWindow?.focus());
}

// A display that sleeps or drops its signal for a moment makes macOS shrink
// the window and then restore its pre-tiling frame, so a window snapped to
// half the screen comes back wider and covers its neighbour. Remember where
// the user left it per display setup and put it back once the setup returns.
const placementGuard = createPlacementGuard();
// Last placement events, kept in the data dir's logs/window-placement.log to diagnose display wake issues.
const placementTrace: string[] = [];
let traceWrite: ReturnType<typeof setTimeout> | undefined;
const tracePlacement = (line: string) => {
  if (!isMac) return;
  placementTrace.push(`${new Date().toISOString()} ${line}`);
  if (placementTrace.length > 300) placementTrace.splice(0, placementTrace.length - 300);
  if (traceWrite) return;
  traceWrite = setTimeout(() => {
    traceWrite = undefined;
    sipApi.writeWindowPlacementLog(`${placementTrace.join("\n")}\n`).catch(() => {});
  }, 1000);
};
const rectText = (r: Rect | null) => (r ? `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}` : "none");
let placementTimer: ReturnType<typeof setTimeout> | undefined;
let commitTimer: ReturnType<typeof setTimeout> | undefined;
const PLACEMENT_COMMIT_MS = 3000;
const currentScreensKey = () => displaysKey(displays());
const windowRect = (): Rect | null => {
  const state = mainWindow?.state();
  if (!state || state.mode !== "normal" || state.minimized) return null;
  const { origin, size } = state.bounds;
  return { x: origin.x, y: origin.y, width: size.width, height: size.height };
};
const schedulePlacementCheck = () => {
  if (placementTimer) clearTimeout(placementTimer);
  placementTimer = setTimeout(() => {
    placementTimer = undefined;
    const current = windowRect();
    if (!current) return;
    const target = placementGuard.restoreTarget(current, currentScreensKey());
    tracePlacement(`check current=${rectText(current)} target=${rectText(target)}`);
    if (target) {
      mainWindow?.setBounds({ origin: { x: target.x, y: target.y }, size: { width: target.width, height: target.height } });
    }
  }, 1200);
};
const rememberPlacement = () => {
  if (placementGuard.disturbed()) {
    tracePlacement(`bounds(disturbed) ${rectText(windowRect())}`);
    schedulePlacementCheck();
    return;
  }
  const rect = windowRect();
  if (!rect) return;
  placementGuard.onBounds(rect, currentScreensKey());
  tracePlacement(`bounds ${rectText(rect)} screens=${currentScreensKey()}`);
  if (commitTimer) clearTimeout(commitTimer);
  commitTimer = setTimeout(() => {
    commitTimer = undefined;
    if (placementGuard.commit(currentScreensKey())) tracePlacement(`commit ${rectText(windowRect())}`);
  }, PLACEMENT_COMMIT_MS + 100);
};
let lastScreensKey: string | undefined;
effect(() => {
  const key = displaysKey(displays());
  if (lastScreensKey === undefined) {
    lastScreensKey = key;
    return;
  }
  if (key === lastScreensKey) return;
  lastScreensKey = key;
  if (commitTimer) clearTimeout(commitTimer);
  commitTimer = undefined;
  placementGuard.onDisplays(key);
  tracePlacement(`displays ${key} window=${rectText(windowRect())}`);
  schedulePlacementCheck();
});

// Hiding the last macOS window keeps warm sessions available. Only a
// real quit asks the native host to release the agent pool.
Application.on("quit", async () => {
  await sipApi.shutdownAgentPool().catch(() => {});
});

mount(() => (
  <Window
    id="main"
    ref={(window) => {
      mainWindow = window;
      tracePlacement("window opened");
      setTimeout(rememberPlacement, 1500);
    }}
    onBoundsChange={rememberPlacement}
    closeOnPress={!isMac}
    onClosePress={() => { if (isMac) mainWindow?.hide(); }}
    title="Sip · 细品"
    defaultSize={{ width: 1380, height: 860 }}
    minSize={{ width: 980, height: 640 }}
    titleBar={os === "windows" ? { style: "default" } : { style: "hidden", height: 36 }}
  >
    <SipShell />
  </Window>
));

void updateIcons("restore");
