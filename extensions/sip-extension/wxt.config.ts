/**
 * [INPUT]: WXT 根据目标浏览器选取入口。package.json 提供扩展版本。
 * [OUTPUT]: 为 Safari 非模块脚本标明 UTF-8 编码。按浏览器声明权限、命令、弹窗、图标倍率、网页可访问脚本和文楷字体。
 * [POS]: Chrome 使用侧边栏。Safari 交给 WXT 转换为 MV2。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defineConfig } from "wxt";

const toolbarIcons = Object.fromEntries(
  [16, 20, 24, 28, 32, 40, 48].map((size) => [size, `icon/${size}.png`]),
);

export default defineConfig({
  srcDir: "src",
  hooks: {
    // -- Safari 的生成式后台页面没有 charset。用 BOM 阻止本地编码误判。 --
    async "build:done"({ config }, { manifest }) {
      if (config.browser !== "safari" || manifest.manifest_version !== 2) return;
      const background = manifest.background as { scripts?: string[] } | undefined;
      const scripts = new Set([
        ...(background?.scripts ?? []),
        ...(manifest.content_scripts ?? []).flatMap(entry => entry.js ?? []),
      ]);
      for (const file of scripts) {
        const target = join(config.outDir, file);
        const source = await readFile(target, "utf8");
        if (!source.startsWith("\uFEFF")) await writeFile(target, "\uFEFF" + source);
      }
    },
  },
  vite: () =>
    process.env.SIP_EXT_FAST === "1"
      ? {
          build: {
            minify: false,
            sourcemap: false,
            cssMinify: false,
            reportCompressedSize: false,
          },
        }
      : {},
  manifest: ({ browser }) => {
    const isSafari = browser === "safari";
    return {
      name: "Sip · 细品",
      short_name: "Sip",
      description: isSafari
        ? "Bilingual web & video reader with contextual lookup, AI side panel & clipper. 网页与视频双语精读、语境划词、YouTube/B站字幕、AI 伴读与一键剪藏（Safari）。"
        : "Bilingual web & video reader with contextual lookup, AI side panel & clipper. 网页与视频双语精读、语境划词、YouTube/B站字幕、AI 伴读与一键剪藏。",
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
        { resources: ["wenkai.woff2"], matches: ["<all_urls>"] },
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
          suggested_key: { default: "Alt+Shift+T", mac: "Alt+Shift+T" },
          description: "翻译选中文本，或切换当前网页双语对照",
        },
        "ask-selection": {
          suggested_key: { default: "Alt+Shift+Q", mac: "Alt+Shift+Q" },
          description: "引用选中文本打开 Sip AI 问答",
        },
        "clip-page": {
          suggested_key: { default: "Alt+Shift+S", mac: "Alt+Shift+S" },
          description: "剪藏当前网页到 Sip 精读",
        },
        "open-companion": {
          suggested_key: { default: "Alt+Shift+B", mac: "Alt+Shift+B" },
          description: "打开 Sip 伴读大脑（有选区时同步引用）",
        },
        "toggle-vocab-highlights": {
          // Chrome 最多预设四个快捷键。保留命令，允许用户自行分配。
          description: "切换当前网页生词本高亮回显",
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
