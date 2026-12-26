/**
 * [INPUT]: 宿主提供 Safari 启用状态和 Sip 应用安装状态。
 * [OUTPUT]: 按语言说明独立窗口和网页抽屉。设置和启动动作交由 Swift 执行。
 * [POS]: Safari 初次引导与返回刷新，共用同一个窗口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
const words = {
  "zh-CN": [
    "在 Safari 里读外文", "已在 Safari 启用", "打开扩展设置，勾选「Sip · 细品」，允许访问你要阅读的网站。再打开 Sip，回到网页刷新一次。",
    "点击 Safari 工具栏里的 Sip，选「独立窗口」即可跨页伴读。也可连接桌面端。",
    "鼠标停在段落上，轻按即可翻译", "将当前网页剪藏到 Sip", "打开扩展设置", "打开 Sip", "下载 Sip",
    "无法自动打开。请前往 Safari 的「设置 → 扩展」启用 Sip，并打开 Sip 桌面端。"
  ],
  "zh-TW": [
    "在 Safari 閱讀外文", "已在 Safari 啟用", "打開延伸功能設定，勾選「Sip · 細品」，允許取用想閱讀的網站。打開 Sip 後重新整理網頁。",
    "按 Safari 工具列的 Sip，選「獨立視窗」即可跨頁伴讀。也可連接桌面端。",
    "游標停在段落上，輕按即可翻譯", "將目前網頁剪藏到 Sip", "延伸功能設定", "打開 Sip", "下載 Sip",
    "無法自動打開。請在 Safari 的「設定 → 延伸功能」啟用 Sip，並開啟桌面版 Sip。"
  ],
  en: [
    "Read with Sip in Safari", "Enabled in Safari", "Open Extensions, enable Sip, and allow access to the sites you read. Start the Sip desktop app and reload your page.",
    "Choose Sip in the Safari toolbar to read across tabs in a separate window. Connecting to the desktop app is optional.",
    "Hover over a paragraph and tap to translate", "Save this page to Sip", "Safari Extensions", "Open Sip", "Get Sip",
    "Open Safari Settings, choose Extensions and turn on Sip. Then start the Sip desktop app."
  ],
  ja: [
    "Safari で外国語を読む", "Safari で有効になりました", "拡張機能の設定で Sip を有効にし、読みたいサイトへのアクセスを許可します。Sip を開いてページを再読み込みしてください。",
    "Safari のツールバーで Sip を開き、別ウインドウでタブを切り替えながら読めます。",
    "段落にカーソルを置き、キーを押して翻訳", "ページを Sip に保存", "拡張機能の設定", "Sip を開く", "Sip を入手",
    "Safari の「設定 → 拡張機能」で Sip を有効にし、デスクトップ版 Sip を開いてください。"
  ]
};
const locale = /^zh/i.test(navigator.language)
  ? (/Hant|TW|HK|MO/i.test(navigator.language) ? "zh-TW" : "zh-CN")
  : /^ja/i.test(navigator.language) ? "ja" : "en";
document.documentElement.lang = locale;
const copy = words[locale];
const element = (id) => document.getElementById(id);
function show(enabled, installed) {
  element("title").textContent = copy[enabled ? 1 : 0];
  element("guide").textContent = copy[enabled ? 3 : 2];
  element("paragraph").textContent = copy[4];
  element("companion").textContent = {
    "zh-CN": "打开网页伴读", "zh-TW": "打開網頁伴讀", en: "Open the reading companion", ja: "ページで伴読を開く",
  }[locale];
  element("clip").textContent = copy[5];
  element("settings").textContent = copy[6];
  element("desktop").textContent = copy[installed ? 7 : 8];
  element("settings").classList.toggle("primary", !enabled);
  element("desktop").classList.toggle("primary", !!enabled);
}
function showFailure() { element("guide").textContent = copy[9]; }
for (const cmd of ["settings", "desktop"]) {
  element(cmd).addEventListener("click", () => {
    if (window.webkit?.messageHandlers?.controller) window.webkit.messageHandlers.controller.postMessage(cmd);
    else showFailure();
  });
}
show(false, true);
