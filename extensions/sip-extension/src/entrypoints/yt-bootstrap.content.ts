/**
 * [INPUT]: WXT 文档启动事件与浏览器资源地址。
 * [OUTPUT]: 从扩展资源加载页面播放器字幕脚本。
 * [POS]: 在 YouTube、B 站和 Netflix 的播放器启动前运行。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getBrowserRuntime } from "../lib/storage";

export default defineContentScript({
  matches: ["*://*.youtube.com/*", "*://*.bilibili.com/*", "*://*.netflix.com/*"],
  runAt: "document_start",
  main() {
    if (document.documentElement?.dataset?.sipYtHook === "1") return;
    if (document.documentElement) {
      document.documentElement.dataset.sipYtHook = "1";
    }
    const api = getBrowserRuntime();
    const getUrl = (api?.runtime as { getURL?: (p: string) => string } | undefined)?.getURL;
    if (!getUrl) return;
    try {
      const script = document.createElement("script");
      script.src = getUrl("yt-hook.js");
      script.async = false;
      script.onload = () => script.remove();
      (document.head ?? document.documentElement).appendChild(script);
    } catch {
      // Ignore injection errors on restricted documents
    }
  },
});
