/**
 * [INPUT]: 使用 nsh 的 mount、effect、桌面窗口、显示器列表与应用事件。按 os.platform 区分平台。窗口承载 SipShell。通过 sipApi 关闭预热连接。用 windowPlacementGuard 守护窗口位置。
 * [OUTPUT]: 挂载主窗口。macOS 关窗时隐藏，收到重开事件时聚焦原窗口。显示器休眠唤醒或短暂断开后，把被系统挪动或改尺寸的窗口放回原处。退出应用时清理本机 Agent。
 * [POS]: Application entry module referenced by nsh.json
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, mount } from "nsh";
import { Application, displays, Window, type WindowRef } from "nsh/desktop";
import { platform } from "os";
import { sipApi } from "./src/api/client";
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
let placementTimer: ReturnType<typeof setTimeout> | undefined;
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
    if (target) {
      mainWindow?.setBounds({ origin: { x: target.x, y: target.y }, size: { width: target.width, height: target.height } });
    }
  }, 1200);
};
const rememberPlacement = () => {
  if (placementGuard.disturbed()) {
    schedulePlacementCheck();
    return;
  }
  const rect = windowRect();
  if (rect) placementGuard.onBounds(rect, currentScreensKey());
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
  placementGuard.onDisplays(key);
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
    ref={(window) => { mainWindow = window; setTimeout(rememberPlacement, 500); }}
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
