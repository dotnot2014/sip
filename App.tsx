/**
 * [INPUT]: appIcons 恢复本机图标。使用 nsh 的 mount、桌面窗口与应用事件。按 os.platform 区分平台。窗口承载 SipShell。通过 sipApi 关闭预热连接。
 * [OUTPUT]: 挂载主窗口。macOS 关窗时隐藏，收到重开事件时聚焦原窗口。退出应用时清理本机 Agent。
 * [POS]: Application entry module referenced by nsh.json
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount } from "nsh";
import { Application, Window, type WindowRef } from "nsh/desktop";
import { platform } from "os";
import { sipApi } from "./src/api/client";
import { updateIcons } from "./src/store/appIcons";
import { SipShell } from "./src/components/SipShell";

const os = platform();
const isMac = os === "macos";
let mainWindow: WindowRef | undefined;

if (isMac) {
  Application.on("reopen", () => mainWindow?.focus());
}

// Hiding the last macOS window keeps warm sessions available. Only a
// real quit asks the native host to release the agent pool.
Application.on("quit", async () => {
  await sipApi.shutdownAgentPool().catch(() => {});
});

mount(() => (
  <Window
    id="main"
    ref={(window) => { mainWindow = window; }}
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
