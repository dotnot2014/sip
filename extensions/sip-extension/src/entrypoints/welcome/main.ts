/**
 * [INPUT]: Chrome 提供当前标签、原生侧栏和真实图钉状态。
 * [OUTPUT]: 打开专属侧栏，确认固定，再体验一段双语阅读。
 * [POS]: 欢迎标签与侧栏共用入口。按标签号隔离，不改全局伴读。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readPin, toolbarApi, deferPinReminder } from "../../lib/toolbarPin.ts";
import { mountManual, pinPath } from "./manual.ts";
import { bindMascot } from "./mascot.ts";
import { studio } from "./studio.ts";

const api = toolbarApi()!;
const params = new URLSearchParams(location.search);
const panel = params.has("panel");
const app = document.querySelector<HTMLElement>("#app")!;
const pinIcon = `<svg viewBox="0 0 20 20" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="${pinPath}"/></svg>`;
const arrow = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>`;
const stroke = `<svg class="lead" viewBox="0 0 104 80" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="3.5"><path d="M6 69c37 4 54-34 33-33-21 1 8 58 57-29m-18 8 18-9 1 21"/></svg>`;

const lesson = `
  <article id="lesson" hidden>
    <small>双语试读　·　猫的午后</small>
    <h2>A Little More Sun</h2>
    <p>Every afternoon, my cat follows a patch of sunlight across the floor.</p>
    <p lang="zh" hidden>每到午后，我的猫就跟着一小片阳光，在地板上慢慢挪动。</p>
    <p>When it reaches my book, we read together.</p>
    <p lang="zh" hidden>等阳光爬上书页，我们就一起读书。</p>
    <button id="translate" aria-pressed="false">显示双语对照</button>
  </article>`;

function mount() {
  app.className = panel ? "onboard panel" : "onboard invite";
  app.innerHTML = `
    ${panel ? stroke : `<header><div class="brand"><img src="/icon/64.png" alt="" width="32" height="32"> Sip <span>细品</span></div>
      <button id="skip" class="setup">暂时跳过</button></header>`}
    <main>
      ${studio}
      <section>
        <div role="status" aria-atomic="true">
          <p class="eyebrow" id="state"></p>
          <h1 id="headline"></h1>
          <p class="description" id="description"></p>
        </div>
        ${panel ? "" : `<button id="start" class="primary setup" disabled>打开 Sip 伴读 ${arrow}</button>`}
        <button id="manual" class="setup">找不到图钉？查看其他固定方式</button>
        <p id="failure" hidden role="alert">当前窗口无法打开侧栏，请用拼图菜单固定。</p>
        ${panel ? "" : `<button class="primary success" id="try">试试双语阅读 ${arrow}</button>${lesson}`}
        <button class="success" id="finish">${panel ? "完成引导" : "完成"}</button>
      </section>
    </main>`;
  bindMascot();
}

function guide() {
  mount();
  const byId = (id: string) => document.getElementById(id)!;
  let pinned = false;
  let opened = false;
  let tabId: number | undefined;
  let channel: BroadcastChannel | undefined;
  let pending = false;
  let stamp = 0;
  const start = document.querySelector<HTMLButtonElement>("#start");
  const manual = () => void api.tabs.create({url: api.runtime.getURL("welcome.html") + "?manual"});
  byId("manual").onclick = manual;

  function render() {
    app.dataset.pinned = String(pinned);
    app.dataset.open = String(opened);
    const step = pinned ? "已固定到工具栏" : panel ? "最后一步" : opened ? "侧栏已打开" : "Sip 已安装";
    byId("state").textContent = step;
    byId("headline").innerHTML = pinned ? "一抬头，就能找到我啦！"
      : panel ? `点一下上面的 <span>${pinIcon} 图钉</span>`
      : opened ? "我在<em>侧栏</em>等你" : "让我住进你的<em>工具栏</em>吧";
    byId("description").innerHTML = pinned ? "下次读网页，点地址栏旁的小猫就能打开 Sip。"
      : panel ? "就在「关闭」按钮旁边。<br>固定后，随时点小猫就能打开 Sip。"
      : opened ? "点一下 Sip 侧栏顶部的图钉，<br>小猫就会出现在 Chrome 工具栏上。"
      : "读网页时，点一下小猫就能翻译、伴读或剪藏。";
    if (start && tabId === undefined && !byId("failure").hidden) start.innerHTML = "查看拼图教程" + arrow;
    if (panel) return;
    if (pinned && opened) read();
    if (!pinned) {
      byId("lesson").hidden = true;
      byId("try").hidden = false;
      app.classList.remove("reading");
    }
  }

  function receive(value?: boolean) {
    if (value === undefined || value === pinned) return;
    pinned = value;
    render();
    if (value) byId("failure").hidden = true;
  }
  async function refresh() {
    const ticket = ++stamp;
    const result = await readPin(api);
    if (ticket === stamp) receive(result);
  }
  api.action?.onUserSettingsChanged?.addListener(({ isOnToolbar }) => {
    if (typeof isOnToolbar !== "boolean") return;
    stamp++;
    receive(isOnToolbar);
  });
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refresh();
  });
  if (!api.action?.onUserSettingsChanged) {
    window.setInterval(() => { if (!document.hidden) void refresh(); }, 1500);
  }
  render();
  void refresh();

  function read() {
    if (!pinned) return;
    byId("lesson").hidden = false;
    byId("try").hidden = true;
    app.classList.add("reading");
  }
  function toggleBilingual() {
    const button = byId("translate");
    const enabled = button.getAttribute("aria-pressed") !== "true";
    button.setAttribute("aria-pressed", String(enabled));
    button.textContent = enabled ? "只看原文" : "显示双语对照";
    document.querySelectorAll<HTMLElement>("#lesson [lang=zh]").forEach(line => line.hidden = !enabled);
  }
  if (!panel) {
    byId("translate").onclick = toggleBilingual;
    byId("try").onclick = () => { read(); byId("translate").focus(); };
  }
  byId("finish").onclick = () => {
    if (panel) channel?.postMessage("done");
    else window.close();
  };

  function connect(id: number) {
    channel = new BroadcastChannel("sip-pin-guide-" + id);
    channel.onmessage = ({ data }) => {
      if (panel) {
        if (data === "hello") channel?.postMessage("open");
        return;
      }
      if (data === "done" && pinned) return window.close();
      if (data === "open" || data === "close") {
        opened = data === "open";
        render();
      }
    };
    channel.postMessage(panel ? "open" : "hello");
    window.addEventListener("pagehide", () => {
      if (panel) channel?.postMessage("close");
      channel?.close();
    }, { once: true });
  }
  if (panel) {
    connect(Number(params.get("panel")));
    return;
  }

  byId("skip").onclick = async () => {
    await deferPinReminder(true);
    window.close();
  };
  // 先配置标签专属的路径。点击时直接 open，保留 Chrome 用户手势。
  async function prepare() {
    try {
      if (!api.sidePanel?.open) throw new Error();
      const id = (await api.tabs.getCurrent())?.id;
      if (id === undefined) throw new Error();
      connect(id);
      await api.sidePanel.setOptions({ tabId: id, enabled: true, path: "welcome.html?panel=" + id });
      tabId = id;
      window.addEventListener("pagehide", () => {
        void api.sidePanel.setOptions({tabId:id, path:"sidepanel.html", enabled:true}).catch(() => {});
      }, { once: true });
    } catch {
      byId("failure").hidden = false;
      render();
    } finally {
      if (start) start.disabled = false;
    }
  }
  void prepare();
  start!.onclick = async () => {
    if (pending) return;
    if (tabId === undefined) return manual();
    pending = true;
    try {
      await api.sidePanel.open({ tabId });
      byId("failure").hidden = true;
    } catch {
      byId("failure").hidden = false;
      opened = false;
      render();
    } finally {
      pending = false;
    }
  };
}

if (params.has("manual")) mountManual();
else guide();
