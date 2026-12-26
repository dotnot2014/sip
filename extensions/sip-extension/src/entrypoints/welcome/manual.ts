/**
 * [INPUT]: mascot 绘制歪头猫。toolbarPin 提供 Chrome MV3 接口和固定状态。
 * [OUTPUT]: 点击拼图后才展示列表和图钉。提供详情入口和关闭动作。
 * [POS]: 侧栏不可用时的备用图解。只以 Chrome 的实际固定状态显示成功。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { bindMascot, mascot } from "./mascot.ts";
import { readPin, toolbarApi } from "../../lib/toolbarPin.ts";

export const pinPath = "M7 4.5h-.25a.75.75 0 0 1 0-1.5h6.5a.75.75 0 0 1 0 1.5H13V10l1.8 1.8q.2.2.2.55v.4q0 .75-.75.75h-3.5v4.6a.75.75 0 0 1-1.5 0v-4.6h-3.5Q5 13.5 5 12.75v-.4q0-.35.2-.55L7 10ZM8.5 4.5v6.1L7.1 12h5.8l-1.4-1.4V4.5Z";

export function mountManual() {
  const paths = {
    // Chrome 工具栏的拼图只有左侧内凹。图钉使用同一套 20 格比例。
    puzzle: "M4.5 17Q3 17 3 15.5v-2.9q0-.55.6-.75a1.94 1.94 0 0 0 0-3.7Q3 7.95 3 7.4V4.5Q3 3 4.5 3H8a2 2 0 0 1 4 0h3.5Q17 3 17 4.5V8a2 2 0 0 1 0 4v3.5q0 1.5-1.5 1.5ZM4.5 4.5v2.34a3.5 3.5 0 0 1 0 6.32v2.34h11v-11Z",
    pin: pinPath,
    check: "m5 12 4 4L19 6",
    arrow: "M5 19 19 5M6 5h13v13",
    star: "m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9L7.5 14 3 9.6l6.2-.9Z",
    more: "M12 5v.2M12 12v.2M12 19v.2",
    close: "m6 6 12 12M6 18 18 6",
    replay: "M3 4v6h6M3 10a9 9 0 1 1 2 8",
  };
  function icon(name: keyof typeof paths) {
    if (name === "puzzle" || name === "pin") {
      return `<svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" fill-rule="evenodd"><path d="${paths[name]}"/></svg>`;
    }
    return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-linecap="round" stroke-linejoin="round" stroke-width="${name === "more" ? 3.4 : 1.8}"><path d="${paths[name]}"/></svg>`;
  }
  const logo = '<img src="/icon/128.png" alt="" width="32" height="32">';
  const app = document.querySelector<HTMLElement>("#app")!;
  app.innerHTML = `
    <header>
      <div class="brand">${logo} Sip <span>细品</span></div>
      <button id="skip" class="setup">关闭指南 ${icon("close")}</button>
    </header>
    <main>
      <section>
        <div role="status" aria-atomic="true">
          <p class="state">${icon("check")}<span id="state">Sip 已安装</span></p>
          <h1 id="title">把 Sip 固定到<em>工具栏</em></h1>
        </div>
        <p class="intro setup">读网页时，点一下 Sip 就能翻译、伴读或剪藏。</p>
        <ol class="setup">
          <li>点击 Chrome 右上角的 <b>${icon("puzzle")} 扩展程序</b></li>
          <li>找到 <b>${logo} Sip · 细品</b>，点击右侧的 <b>${icon("pin")} 图钉</b></li>
        </ol>
        <div class="setup help">
          <button id="details">找不到图钉？到扩展详情中固定 ${icon("arrow")}</button>
          <p id="hint" hidden>在详情页打开「固定到工具栏」开关。</p>
        </div>
        <div class="success">
          <p class="intro">打开一篇文章，点击地址栏旁的 Sip 图标，<br>就可以开始翻译、伴读或剪藏了。</p>
          <button id="finish">完成</button>
        </div>
      </section>
      <figure>
        <div class="drawing">
          ${mascot}
          <div class="window">
            <div class="tabbar"><i></i><i></i><i></i></div>
            <div class="toolbar">
              <div class="address">${icon("star")}</div>
              <div class="target success">${logo}</div>
              <button type="button" class="target puzzle" aria-expanded="false" aria-controls="extensions-list"
                aria-label="示意图：扩展程序">${icon("puzzle")}</button>
              <div class="avatar"></div>${icon("more")}
            </div>
            <div class="paper"><i></i><i></i><i></i><i></i><i></i><i></i></div>
          </div>
          <div class="menu setup" id="extensions-list" hidden>
            <div class="label">扩展程序 <button id="close-menu" aria-label="收起扩展程序列表">${icon("close")}</button></div>
            <div class="item">${logo} Sip · 细品 <button class="target pin" aria-label="示意图：固定 Sip">${icon("pin")}</button>${icon("more")}</div>
          </div>
          <svg aria-hidden="true" class="pointer" viewBox="0 0 32 36"><path d="M3 3 28 19 17 20 23 31 17 34 11 23 3 31Z" stroke-linejoin="round" stroke-width="2.4"/></svg>
        </div>
        <figcaption><span id="caption" role="status">点拼图，打开扩展程序列表</span><button id="replay" class="setup">${icon("replay")} 播放演示</button></figcaption>
      </figure>
    </main>`;

  bindMascot();
  const api = toolbarApi()!;
  const title = document.getElementById("title")!;
  const finish = document.getElementById("finish")!;
  const skip = document.getElementById("skip")!;
  const hint = document.getElementById("hint")!;
  const pointer = document.querySelector<SVGElement>(".pointer")!;

  const puzzle = document.querySelector<HTMLButtonElement>(".puzzle")!;
  const pin = document.querySelector<HTMLButtonElement>(".pin")!;
  const menu = document.getElementById("extensions-list")!;
  const caption = document.getElementById("caption")!;
  const replay = document.getElementById("replay")!;
  let motion: Animation | undefined;

  function setMenu(open: boolean) {
    menu.hidden = !open;
    puzzle.setAttribute("aria-expanded", String(open));
    caption.textContent = open ? "点 Sip 右侧的图钉" : "点拼图，打开扩展程序列表";
    pin.classList.remove("pressed");
  }

  function stopDemo() {
    motion?.cancel();
    motion = undefined;
    pointer.classList.remove("playing");
  }

  function closeMenu() {
    stopDemo();
    setMenu(false);
    puzzle.focus({ preventScroll: true });
  }

  function demonstratePin() {
    if (menu.hidden) return;
    pin.classList.add("pressed");
    caption.textContent = "请在 Chrome 右上角完成固定";
  }

  puzzle.onclick = () => {
    stopDemo();
    setMenu(menu.hidden);
  };
  pin.onclick = () => {
    stopDemo();
    demonstratePin();
  };
  document.getElementById("close-menu")!.onclick = closeMenu;
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && (motion || !menu.hidden)) closeMenu();
  });
  document.addEventListener("pointerdown", (event) => {
    if (event.target instanceof Element && event.target.closest(".puzzle, #extensions-list, #replay")) return;
    if (motion || !menu.hidden) {
      stopDemo();
      setMenu(false);
    }
  });

  // 每一次按下都在对应的动画结束后发生。手动操作会取消余下步骤。
  replay.onclick = () => {
    stopDemo();
    setMenu(false);
    replay.innerHTML = `${icon("replay")} 重播演示`;
    pointer.classList.add("playing");
    const press = (from: string, to: string, done: () => void) => {
      const action = pointer.animate([
        { transform: from }, { transform: to, offset: .74 },
        { transform: to + " scale(.76)" },
      ], { duration: 1250, easing: "ease-in-out", fill: "forwards" });
      motion = action;
      action.onfinish = () => {
        if (motion !== action) return;
        action.cancel();
        done();
      };
    };
    const puzzlePoint = "translate(0,0)";
    press("translate(-24cqw,20cqw)", puzzlePoint, () => {
      setMenu(true);
      press(puzzlePoint, "translate(1.5cqw,28.5cqw)", () => {
        stopDemo();
        demonstratePin();
      });
    });
  };

  function showState(pinned: boolean) {
    if (app.dataset.pinned === String(pinned)) return;
    const hadFocus = document.activeElement instanceof HTMLButtonElement;
    const start = (menu.hidden ? puzzle : app.querySelector(".item img")!).getBoundingClientRect();
    stopDemo();
    setMenu(false);
    puzzle.disabled = pinned;
    if (pinned) caption.textContent = "Sip 已固定到工具栏";
    const target = app.querySelector<HTMLElement>(".target.success")!;
    target.classList.remove("arrive");
    app.dataset.pinned = String(pinned);
    document.getElementById("state")!.textContent = pinned ? "固定成功" : "Sip 已安装";
    title.innerHTML = pinned ? "Sip 已在<em>工具栏</em>上" : "把 Sip 固定到<em>工具栏</em>";
    if (pinned && start.width && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const end = target.querySelector("img")!.getBoundingClientRect();
      target.style.setProperty("--from-x", (start.left - end.left) + "px");
      target.style.setProperty("--from-y", (start.top - end.top) + "px");
      target.classList.add("arrive");
    }
    if (hadFocus && document.activeElement?.id !== "cat") (pinned ? finish : skip).focus({ preventScroll: true });
  }

  // 先监听再读取。迟到的查询结果不能覆盖用户刚刚切换的状态。
  let revision = 0;
  async function refresh() {
    const request = ++revision;
    const pinned = await readPin(api);
    if (request === revision && pinned !== undefined) showState(pinned);
  }
  api.action?.onUserSettingsChanged?.addListener(({ isOnToolbar }) => {
    if (isOnToolbar === undefined) return;
    revision++;
    showState(isOnToolbar);
  });
  window.addEventListener("focus", refresh);
  // 从扩展详情切回指南时再播放庆祝动画。
  app.classList.toggle("away", document.hidden);
  document.addEventListener("visibilitychange", () => {
    app.classList.toggle("away", document.hidden);
    if (!document.hidden) void refresh();
  });
  if (!api.action?.onUserSettingsChanged && typeof api.action?.getUserSettings === "function") {
    // 旧版 Chrome 展开工具栏菜单时页面不一定失焦。
    window.setInterval(() => { if (!document.hidden) void refresh(); }, 1500);
  }
  void refresh();

  skip.onclick = finish.onclick = () => window.close();
  document.getElementById("details")!.onclick = async () => {
    hint.hidden = false;
    try {
      const text = encodeURIComponent("固定到工具栏");
      await api.tabs.create({ url: `chrome://extensions/?id=${api.runtime.id}#:~:text=${text}` });
    } catch {
      hint.textContent = "请打开 Chrome 的「管理扩展程序」，在 Sip 详情中开启「固定到工具栏」。";
    }
  };
}
