/**
 * [INPUT]: 本机 Pinterest 个人页和已保存页的可见画板卡片。原生浏览器轮询此表达式。
 * [OUTPUT]: 主页只返回账号。画板页返回路径、名称和读取进度，跳过带锁卡片。
 * [POS]: 仅访问当前站点的文档。滚动发生在临时窗口，已收集的卡片随窗口销毁。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
(() => {
  const result = value => JSON.stringify(value);
  if (location.origin !== "https://www.pinterest.com" || /^\/(login|signup|challenge)(\/|$)/.test(location.pathname)) {
    return result({ blocked: true });
  }
  function profile(path) {
    const match = path.match(/^\/([\w]+)(?:\/_(?:created|saved|boards))?\/?$/i);
    return match && !/^(?:me|settings|ideas|today|explore|home|search|pin|business|shopping|discover|following|notifications|_)$/i.test(match[1])
      ? match[1].toLowerCase() : "";
  }
  const owner = profile(location.pathname);
  const name = document.querySelector('[data-test-id="profile-username"]')?.textContent.trim().replace(/^@/, "").toLowerCase();
  if (!BOARD_OWNER) {
    // -- /me/ 跳转到自己的主页。若回到首页，只认导航区的个人入口。 --
    if (/^\/me\/?$/.test(location.pathname) && /^\w+$/.test(name || "")) {
      return result({ ready: true, account: name });
    }
    if (owner && (!name || name === owner)) return result({ ready: true, account: owner });
    for (const el of document.querySelectorAll('[data-test-id="header-profile"],[data-test-id="profile-button"],[data-test-id="header-profile-button"],header a[href$="/_saved/"],nav a[href$="/_saved/"]')) {
      const link = el.closest("a[href]") || el.querySelector("a[href]");
      const account = link && link.origin === location.origin && profile(link.pathname);
      if (account) return result({ ready: true, account });
    }
    const field = document.querySelector('input[name="username"],input#username');
    if (location.pathname.startsWith("/settings/edit-profile") && /^[\w]+$/.test(field?.value || "")) {
      return result({ ready: true, account: field.value.toLowerCase() });
    }
    return result({ ready: false });
  }
  if (owner !== BOARD_OWNER || (name && /^[\w]+$/.test(name) && name !== owner)) return result({ ready: false });
  const state = window.__sipBoardScan ||= { items: new Map(), stable: 0, hidden: false };
  const before = state.items.size;
  const lock = '[data-test-id*="secret"],[data-test-id*="lock"],[aria-label*="locked" i],[aria-label*="secret" i],[aria-label*="private" i],[aria-label*="私密"],[aria-label*="保密"],[aria-label*="シークレット"],[aria-label*="비밀"]';
  for (const link of document.querySelectorAll('a[href]')) {
    if (link.origin !== location.origin || !/^\/[^/]+\/[^/_][^/]*\/?$/.test(link.pathname)) continue;
    const card = link.closest('[data-test-id="board-card"]') || link;
    const label = card.querySelector('[data-test-id="board-card-title"]');
    if (!label && !card.matches('[data-test-id="board-card"]') && !link.matches('[data-test-id="board-rep-tap-area-link"]')) continue;
    const path = link.pathname;
    if (card.matches(lock) || card.querySelector(lock)) {
      state.hidden = true;
      state.items.delete(path);
      continue;
    }
    const title = (label?.textContent || card.querySelector("h2,h3")?.textContent || link.getAttribute("aria-label") || link.innerText || "").trim().split("\n")[0];
    if (title) state.items.set(path, { path, title: title.slice(0, 180) });
  }
  const root = document.scrollingElement || document.documentElement;
  let scroller = document.querySelector('[data-test-id="board-card"]')?.parentElement;
  while (scroller && scroller !== root) {
    if (scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY)) break;
    scroller = scroller.parentElement;
  }
  scroller ||= root;
  const height = scroller === root ? innerHeight : scroller.clientHeight;
  const bottom = scroller.scrollTop + height >= scroller.scrollHeight - 4;
  const pending = document.querySelector('[aria-busy="true"],[role="progressbar"]');
  state.stable = bottom && !pending && before === state.items.size ? state.stable + 1 : 0;
  const present = state.items.size > 0 || state.hidden || !!document.querySelector('[data-test-id="boards-empty-state"],[data-test-id="board-grid"]');
  if (!bottom) scroller.scrollTop += Math.floor(height * 0.88);
  return result({
    account: owner, boards: Array.from(state.items.values()), hidden: state.hidden,
    ready: present && state.stable >= 3, present
  });
})()
