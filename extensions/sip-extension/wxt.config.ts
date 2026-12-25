/**
 * [INPUT]: WXT 根据目标浏览器选取入口。package.json 提供扩展版本。
 * [OUTPUT]: 按浏览器声明权限、命令、弹窗、图标倍率和网页可访问脚本。
 * [POS]: Chrome 使用侧边栏。Safari 交给 WXT 转换为 MV2。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { defineConfig } from "wxt";

const toolbarIcons = Object.fromEntries(
  [16, 20, 24, 28, 32, 40, 48].map((size) => [size, `icon/${size}.png`]),
);

export default defineConfig({
  srcDir: "src",
  manifest: ({ browser }) => {
    const isSafari = browser === "safari";
    return {
      name: "Sip · 细品",
      short_name: "Sip",
      description:
        "双语对照翻译、图鉴级语境划词与长难句拆解、全网生词本高亮、YouTube/B站/Netflix 双语字幕与时间轴、伴读大脑与一键剪藏（Safari & Chrome）。",
      icons: {
        ...toolbarIcons,
        64: "icon/64.png",
        128: "icon/128.png",
      },
      permissions: isSafari
        ? ["storage", "activeTab", "contextMenus"]
        : ["storage", "activeTab", "contextMenus", "sidePanel"],
      ...(isSafari
        ? {}
        : {
            side_panel: {
              default_path: "sidepanel.html",
            },
          }),
      host_permissions: ["http://127.0.0.1/*", "http://localhost/*", "<all_urls>"],
      web_accessible_resources: [
        {
          resources: ["yt-hook.js"],
          matches: [
            "*://*.youtube.com/*",
            "*://*.bilibili.com/*",
            "*://*.netflix.com/*",
          ],
        },
      ],
      commands: {
        "toggle-bilingual": {
          suggested_key: { default: "Alt+T", mac: "Alt+T" },
          description: "切换当前网页双语对照翻译",
        },
        "toggle-vocab-highlights": {
          suggested_key: { default: "Alt+H", mac: "Alt+H" },
          description: "切换当前网页生词本高亮回显",
        },
        "clip-page": {
          suggested_key: { default: "Alt+S", mac: "Alt+S" },
          description: "剪藏当前网页到 Sip 精读",
        },
        "open-companion": {
          suggested_key: { default: "Alt+B", mac: "Alt+B" },
          description: "打开 Sip 伴读大脑",
        },
        "open-spotlight": {
          // Chrome 最多预设四个快捷键。保留命令，允许用户自行分配。
          description: "检索 Sip 知识库（网页内按 Cmd/Ctrl+Shift+K）",
        },
      },
      action: {
        default_title: "Sip · 细品",
        default_icon: toolbarIcons,
      },
    };
  },
});
