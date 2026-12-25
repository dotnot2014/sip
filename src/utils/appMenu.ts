/**
 * [INPUT]: desktopPlatform 统一系统识别。depends on effect from "nsh", Menu and MenuItem from "nsh/desktop", resolvedUiLocale from "./i18n", updaterState/checkForUpdatesNow/restartToApplyUpdate from ../store/updater, and navigation/modal callbacks from ../store/appStore
 * [OUTPUT]: exports buildNativeAppMenuItems and useNativeAppMenu hook that reactively syncs the macOS application menu bar (including dynamic "Check for Updates…" / download progress / "Restart to Update" items while preserving all standard system Edit/Window roles)
 * [POS]: 仅在菜单文案或动作变化时替换原生菜单。Native macOS menu bar integration mounted once in SipShell
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import { isMacPlatform } from "./desktopPlatform";
import {
  commandOpen,
  openCurrentVersionWhatsNew,
  openReadingGuide,
  openSettingsPage,
  settingsSection,
} from "../store/appStore";
import {
  checkForUpdatesNow,
  restartToApplyUpdate,
  updaterState,
  type UpdaterSnapshot,
} from "../store/updater";
import { resolvedUiLocale, type ResolvedUiLocale } from "./i18n";

function menuCopy(locale: ResolvedUiLocale) {
  if (locale === "en") {
    return {
      about: "About Sip",
      checkUpdates: "Check for Updates…",
      checkingUpdates: "Checking for Updates…",
      downloading: "Downloading Update…",
      preparing: "Preparing Update…",
      restartToUpdate: (ver: string) => `Restart to Update to v${ver}…`,
      settings: "Settings…",
      edit: "Edit",
      view: "View",
      commandPalette: "Command Palette…",
      window: "Window",
      help: "Help",
      guide: "Reading Guide",
      whatsNew: "What's New in This Version",
    };
  }
  if (locale === "zh-TW") {
    return {
      about: "關於 Sip · 細品",
      checkUpdates: "檢查更新…",
      checkingUpdates: "正在檢查更新…",
      downloading: "正在下載更新…",
      preparing: "正在準備安裝…",
      restartToUpdate: (ver: string) => `立即重啟以更新至 v${ver}…`,
      settings: "設定…",
      edit: "編輯",
      view: "檢視",
      commandPalette: "命令面板…",
      window: "視窗",
      help: "說明",
      guide: "使用指南",
      whatsNew: "查看本版更新說明",
    };
  }
  if (locale === "ja") {
    return {
      about: "Sip について",
      checkUpdates: "アップデートを確認…",
      checkingUpdates: "アップデートを確認中…",
      downloading: "アップデートをダウンロード中…",
      preparing: "インストールを準備中…",
      restartToUpdate: (ver: string) => `再起動して v${ver} に更新…`,
      settings: "設定…",
      edit: "編集",
      view: "表示",
      commandPalette: "コマンドパレット…",
      window: "ウインドウ",
      help: "ヘルプ",
      guide: "利用ガイド",
      whatsNew: "このバージョンの新機能",
    };
  }
  return {
    about: "关于 Sip · 细品",
    checkUpdates: "检查更新…",
    checkingUpdates: "正在检查更新…",
    downloading: "正在下载更新…",
    preparing: "正在准备安装…",
    restartToUpdate: (ver: string) => `立即重启以更新至 v${ver}…`,
    settings: "设置…",
    edit: "编辑",
    view: "视图",
    commandPalette: "命令面板…",
    window: "窗口",
    help: "帮助",
    guide: "使用指南",
    whatsNew: "查看本版更新说明",
  };
}

export function buildNativeAppMenuItems(
  st: UpdaterSnapshot,
  locale: ResolvedUiLocale,
): MenuItem[] {
  const c = menuCopy(locale);

  const openAbout = () => openSettingsPage("about");
  const triggerCheck = () => {
    openSettingsPage("about");
    void checkForUpdatesNow({ quiet: false });
  };

  let updaterItem: MenuItem;
  if ((st.phase === "ready" || st.phase === "scheduled") && st.update) {
    updaterItem = {
      label: c.restartToUpdate(st.update.version),
      symbol: "arrow.triangle.2.circlepath",
      onSelect: () => void restartToApplyUpdate(),
    };
  } else if (st.phase === "downloading" || st.phase === "preparing") {
    updaterItem = {
      label: st.phase === "preparing" ? c.preparing : c.downloading,
      symbol: "arrow.down.circle",
      onSelect: openAbout,
    };
  } else if (st.phase === "checking") {
    updaterItem = {
      label: c.checkingUpdates,
      disabled: true,
    };
  } else {
    updaterItem = {
      label: c.checkUpdates,
      symbol: "arrow.triangle.2.circlepath",
      onSelect: triggerCheck,
    };
  }

  return [
    {
      label: "Sip",
      submenu: [
        { label: c.about, onSelect: openAbout },
        updaterItem,
        { type: "separator" },
        {
          label: c.settings,
          shortcut: "mod+,",
          onSelect: () => openSettingsPage(settingsSection()),
        },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "showAll" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: c.edit,
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: c.view,
      submenu: [
        {
          label: c.commandPalette,
          shortcut: "mod+k",
          onSelect: () => commandOpen.set(true),
        },
        { type: "separator" },
        { role: "toggleFullScreen" },
      ],
    },
    {
      label: c.window,
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        { type: "separator" },
        { role: "close" },
      ],
    },
    {
      label: c.help,
      submenu: [
        { label: c.guide, onSelect: () => void openReadingGuide() },
        { label: c.whatsNew, onSelect: () => openCurrentVersionWhatsNew() },
        { type: "separator" },
        updaterItem,
      ],
    },
  ];
}

/**
 * Installs and reactively maintains Sip's native macOS menu bar.
 * No-op on Windows/Linux (preserving native window chrome) and headless tests.
 */
export function useNativeAppMenu(): void {
  if (!isMacPlatform()) return;

  let installed = "";
  effect(() => {
    const st = updaterState();
    const loc = resolvedUiLocale();
    const action = st.phase === "ready" || st.phase === "scheduled"
      ? `restart:${st.update?.version}`
      : st.phase === "checking" || st.phase === "downloading" || st.phase === "preparing" ? st.phase : "check";
    const key = `${loc}:${action}`;
    if (installed === key) return;
    try {
      Menu.setApplicationMenu(buildNativeAppMenuItems(st, loc));
      installed = key;
    } catch {
      // Ignore in headless test runners where desktop menu bar is unavailable.
    }
  });
}
