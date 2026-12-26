# PM-006: Windows / Linux 复用 macOS 留白图标导致任务栏缩水

- **严重级别**：P2（跨平台视觉回归）
- **涉及模块**：`nsh.json`、`assets/app-icon.png`、`assets/app-icon-desktop.png`、`assets/AppIcon.icon`、`scripts/check-sip-guards.mjs`、`scripts/release.sh`

## 现象与根因

- macOS Big Sur+ HIG 要求 `.icns` / 应用包图标在 `1024×1024` 画布四周留出 100px 透明外边距（有效底板 `824×824`，占比 `80.5%`）。
- Windows 11 任务栏 `.ico` 与 Linux 桌面图标不会再叠加外留白，默认期望满画布（`~100%`）图标。
- 此前 `nsh.json` 使用单一字符串 `"icon": "assets/app-icon.png"`，导致三端共用带 macOS 留白的图。在 Windows 11 任务栏实测 Sip 图标仅为 `69×69 px`（邻近正常图标 `81–85 px`，比例 `81.2%`），刚好缩水了一圈透明边距。

## 修复与红线

- `nsh.json` 必须按平台拆分 `icon`：
  - `"macos": "assets/app-icon.png"`（保留 824/1024 透明留白）
  - `"windows": "assets/app-icon-desktop.png"`（1024×1024 满画布、圆角四角透明）
  - `"linux": "assets/app-icon-desktop.png"`（同上）
- **不要**在 `nsh.json` 里写 `"icon.default"`：`nsh 0.11.1` 不识别该字段并会输出未知键警告。
- 更新品牌图标时，同步从 `assets/AppIcon.icon` 导出满画布桌面图并转为 8-bit RGBA PNG（`ictool` 默认输出 16-bit RGBA）：
  ```bash
  "/Applications/Xcode.app/Contents/Applications/Icon Composer.app/Contents/Executables/ictool" \
    assets/AppIcon.icon --export-image \
    --output-file assets/app-icon-desktop.png \
    --platform macOS --rendition Default \
    --width 1024 --height 1024 --scale 1 --design-generation 26
  python3 -c 'from PIL import Image; Image.open("assets/app-icon-desktop.png").convert("RGBA").save("assets/app-icon-desktop.png", format="PNG", optimize=True)'
  ```
- 已由 `scripts/check-sip-guards.mjs`（校验三端路径分离、1024×1024 RGBA 尺寸、macOS 78%–84% 留白比例与 Windows/Linux ≥95% 满画布及透明圆角）和 `scripts/release.sh`（将 `assets/app-icon-desktop.png` 纳入 OTA 原生变更护栏）自动守卫。

## 教训

- 桌面图标尺寸规范按操作系统分开，禁止假设同一张带平台网格留白的 PNG 可直接三端通用。
