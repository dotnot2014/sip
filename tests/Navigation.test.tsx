/**
 * [INPUT]: ReaderScale 提供百段长文、多个频道与本地检索。
 * [OUTPUT]: 核对全部订阅的未读偏好、显式重置和导航快照。验证直接跳转、同栏目多次往返与跨页恢复。未读跨页与节目组检索都能往返。验证续读写入失败及异步切文。验证回顶和相邻项。验证离开页面后恢复选中项、筛选词与阅读位置。
 * [POS]: 侧栏、设置和阅读区共用的连续操作回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

const reader = (extra: Record<string, string> = {}) => open("./ReaderScale.tsx", {
  clock: {}, locale: "zh-CN", platform: "macos", width: 1380, height: 860,
  storage: { "audit.size": "12", "audit.long": "1", ...extra },
});
const input = "id:stream-search-input";
const selected = "id:stream-article-article-5";
async function reading(app: Awaited<ReturnType<typeof reader>>) {
  await app.waitFor("id:article-document");
  await app.keyboard.press("mod+f");
  await app.waitFor(input);
  await app.type(input, "城市");
  await app.submit(input);
  await app.waitFor(selected);
  await app.press(selected);
  await app.waitFor("text:河畔观察手记 · 6 篇");
  await app.scroll("id:article-scroll", 2900);
  await app.wait(250);
  const y = () => app.layout("id:article-scroll")!.y - app.layout("id:article-document")!.y;
  const at = y();
  expect(at).toBeGreaterThan(1500);
  return async () => {
    await app.waitFor("id:article-document");
    await app.wait(300);
    expect(app.shows(input)).toBe(true);
    expect(app.value(input)).toBe("城市");
    expect(app.accessibility(selected)?.selected).toBe(true);
    expect(app.shows("id:stream-article-article-1")).toBe(false);
    expect(Math.abs(y() - at)).toBeLessThan(50);
  };
}

test("从设置返回同一条搜索结果和长文段落", async () => {
  using app = await reader();
  const verify = await reading(app);
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-back-btn");
  await app.press("id:settings-back-btn");
  await verify();
});

test("后退恢复阅读，前进恢复栏目，另选栏目清除前进分支", async () => {
  using app = await reader();
  const verify = await reading(app);
  await app.press("id:sidebar-knowledge-btn");
  await app.waitFor("id:sidebar-back");
  await app.press("id:sidebar-back");
  await verify();
  await app.press(selected);
  await app.keyboard.press("mod+]");
  await app.waitUntil(() => !app.shows("id:article-document"));
  expect(app.accessibility("id:sidebar-knowledge-btn")?.selected).toBe(true);
  await app.keyboard.press("mod+[");
  await verify();
  await app.press("id:sidebar-saved-btn");
  expect(app.accessibility("id:sidebar-forward")?.disabled).toBe(true);
});

for (const behavior of ["slow", "reject"]) {
  test("写入已读期间不跳错文章 · " + behavior, async () => {
    using app = await reader({ "audit.read": behavior, "audit.long": "" });
    await app.waitFor("text:河畔观察手记 · 1 篇");
    await app.keyboard.press("m");
    await app.waitFor("text:读完并继续");
    await app.press("id:article-next");
    if (behavior === "slow") {
      await app.press("id:stream-article-article-3");
      await app.wait(800);
      expect(app.shows("text:河畔观察手记 · 4 篇")).toBe(true);
    } else {
      await app.waitUntil(() => app.texts().some(text => text.includes("测试暂时无法写入")));
      expect(app.shows("text:河畔观察手记 · 1 篇")).toBe(true);
      expect(app.shows("text:读完并继续")).toBe(true);
    }
  });
}

test("长文阅读进度可点击回顶，文末预告与实际切文一致", async () => {
  using app = await reader();
  await app.waitFor("id:article-document");
  await app.scroll("id:article-scroll", 2900);
  await app.waitFor("id:article-progress-top");
  await app.press("id:article-progress-top");
  await app.waitUntil(() => !app.shows("id:article-progress-top"));
  expect(app.layout("id:article-title")!.y).toBeLessThan(240);
  await app.scroll("id:article-scroll", 100000);
  await app.wait(250);
  expect(app.accessibility("id:article-next-title")?.label).toBe("声音的地图，记录清晨的鸟鸣");
  await app.press("id:article-next");
  await app.waitFor("text:河畔观察手记 · 2 篇");
  expect(app.accessibility("id:article-title")?.label).toBe("声音的地图，记录清晨的鸟鸣");
  await app.scroll("id:article-scroll", 100000);
  await app.wait(250);
  await app.press("id:article-previous");
  await app.waitFor("text:河畔观察手记 · 1 篇");
});

test("读到第二页后，进入设置再退出仍保留未读筛选和当前行", async () => {
  using app = await reader({ "audit.paged": "local", "audit.long": "" });
  await app.waitFor("text:河畔观察手记 · 1 篇");
  await app.press("id:stream-filter-btn");
  await app.press("id:stream-filter-unread");
  await app.waitFor("id:stream-article-article-1");
  await app.press("id:stream-article-article-1");
  for (let n = 2; n < 16; n++) {
    await app.waitFor("text:河畔观察手记 · " + n + " 篇");
    await app.keyboard.press("e");
  }
  await app.waitFor("text:河畔观察手记 · 16 篇");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-back-btn");
  await app.keyboard.press("escape");
  await app.waitFor("id:stream-article-article-15");
  expect(app.accessibility("id:stream-article-article-15")?.selected).toBe(true);
  expect(app.shows("id:stream-article-article-0")).toBe(false);
  await app.keyboard.press("e");
  await app.waitFor("text:河畔观察手记 · 17 篇");
});

const allSubscriptionsUnreadKey = "sip.allSubscriptions.unreadOnly";

test("全部订阅未读偏好在侧栏重进、重启和重置后生效", async () => {
  const readRow = "id:stream-article-article-0";
  const unreadRow = "id:stream-article-article-1";
  let storage: Record<string, string>;
  {
    using app = await reader({ "audit.firstArticleRead": "1" });
    await app.waitFor(readRow);
    await app.press("id:stream-filter-btn");
    await app.press("id:stream-filter-unread");
    await app.waitFor(unreadRow);
    expect(app.shows(readRow)).toBe(false);

    await app.press("id:sidebar-member-rss:feed-0");
    await app.waitFor(readRow);
    await app.press("id:stream-filter-btn");
    await app.press("id:stream-filter-all");
    await app.press("id:sidebar-all-subs");
    await app.waitFor("id:stream-article-article-2");
    expect(app.shows(readRow)).toBe(false);
    await app.waitUntil(() => app.storage()[allSubscriptionsUnreadKey] === "1");
    storage = app.storage();
  }
  {
    using app = await reader(storage);
    await app.waitFor(unreadRow);
    expect(app.shows(readRow)).toBe(false);
    await app.press("id:stream-filter-btn");
    await app.press("id:stream-filter-reset");
    await app.waitFor(readRow);
    await app.waitUntil(() => app.storage()[allSubscriptionsUnreadKey] === "0");
    storage = app.storage();
  }
  using app = await reader(storage);
  await app.waitFor(readRow);
});

test("全部订阅历史优先于未读偏好，恢复时不会写入偏好", async () => {
  using app = await reader({ "audit.firstArticleRead": "1" });
  const readRow = "id:stream-article-article-0";
  const unreadRow = "id:stream-article-article-1";
  await app.waitFor(readRow);
  await app.press("id:sidebar-knowledge-btn");
  await app.press("id:sidebar-all-subs");
  await app.waitFor(readRow);
  await app.press("id:stream-filter-btn");
  await app.press("id:stream-filter-unread");
  await app.waitFor(unreadRow);
  await app.press("id:sidebar-back");
  await app.press("id:sidebar-back");
  await app.waitFor(readRow);
  await app.waitUntil(() => app.storage()[allSubscriptionsUnreadKey] === "1");

  // 历史中已经显示全部。用户仍可明确把偏好改回全部。
  await app.press("id:stream-filter-btn");
  await app.press("id:stream-filter-all");
  await app.waitUntil(() => app.storage()[allSubscriptionsUnreadKey] === "0");
});

test("离开节目组后，后退恢复节目输入词和选中集", async () => {
  using app = await reader({ "audit.group": "audio" });
  await app.waitFor("text:我的频道");
  await app.press("text:我的频道");
  await app.waitFor("text:80 集");
  await app.press("id:stream-search-toggle");
  await app.type(input, "125");
  await app.submit(input);
  const episode = "id:stream-episode-ep-244";
  await app.waitFor(episode);
  await app.press(episode);
  await app.waitUntil(() => app.accessibility(episode)?.selected === true);
  await app.press("id:sidebar-knowledge-btn");
  await app.press("id:sidebar-back");
  await app.waitFor(episode);
  expect(app.value(input)).toBe("125");
  expect(app.accessibility(episode)?.selected).toBe(true);
  expect(app.shows("id:stream-episode-ep-120")).toBe(false);
});

async function jump(app: Awaited<ReturnType<typeof reader>>, id: string) {
  const type = id.startsWith("article-") ? "article" : "episode";
  await app.keyboard.press("mod+k");
  await app.waitFor("id:command-input");
  await app.type("id:command-input", id);
  const row = `id:cmd-hit-${type}-${id}`;
  await app.waitFor(row);
  await app.press(row);
}

test("全局直达能在同一栏目多次前进和后退，恢复段落与原筛选", async () => {
  using app = await reader({ "sip.command.localOnly": "1" });
  const verify = await reading(app);
  await jump(app, "article-0");
  await app.waitFor("text:河畔观察手记 · 1 篇");
  expect(app.value(input)).toBe("城市");
  await jump(app, "article-11");
  await app.waitFor("text:河畔观察手记 · 12 篇");
  await app.press("id:sidebar-back");
  await app.waitFor("text:河畔观察手记 · 1 篇");
  await app.press("id:sidebar-back");
  await verify();
  await app.press("id:sidebar-forward");
  await app.waitFor("text:河畔观察手记 · 1 篇");
  await app.press("id:sidebar-forward");
  await app.waitFor("text:河畔观察手记 · 12 篇");
  expect(app.accessibility("id:stream-article-article-11")?.selected).toBe(true);
});

test("节目组直达组外节目后返回原检索与选中单集", async () => {
  using app = await reader({ "audit.group": "audio", "sip.command.localOnly": "1" });
  await app.waitFor("text:我的频道");
  await app.press("text:我的频道");
  await app.waitFor("text:80 集");
  await app.press("id:stream-search-toggle");
  await app.type(input, "125");
  await app.submit(input);
  const episode = "id:stream-episode-ep-244";
  await app.waitFor(episode);
  await app.press(episode);
  await app.waitUntil(() => app.accessibility(episode)?.selected === true);
  await jump(app, "ep-2");
  const other = "id:stream-episode-ep-2";
  await app.waitUntil(() => app.accessibility(other)?.selected === true);
  await app.press("id:sidebar-back");
  await app.waitFor(episode);
  expect(app.value(input)).toBe("125");
  expect(app.accessibility(episode)?.selected).toBe(true);
  await app.press("id:sidebar-forward");
  await app.waitUntil(() => app.accessibility(other)?.selected === true);
});

for (const unread of [false, true]) {
  test("第二页离开栏目后恢复选中行，可继续下一篇 · " + (unread ? "未读" : "全部"), async () => {
    using app = await reader({ "audit.paged": "local", "audit.long": "" });
    await app.waitFor("text:河畔观察手记 · 1 篇");
    if (unread) {
      await app.press("id:stream-filter-btn");
      await app.press("id:stream-filter-unread");
      await app.waitFor("id:stream-article-article-1");
      await app.press("id:stream-article-article-1");
    }
    for (let n = unread ? 2 : 1; n < 16; n++) {
      await app.waitFor("text:河畔观察手记 · " + n + " 篇");
      await app.keyboard.press("e");
    }
    await app.waitFor("text:河畔观察手记 · 16 篇");
    await app.press("id:sidebar-knowledge-btn");
    await app.press("id:sidebar-back");
    await app.waitFor("text:河畔观察手记 · 16 篇");
    await app.wait(340);
    const row = "id:stream-article-article-15";
    expect(app.accessibility(row)?.selected).toBe(true);
    expect(app.layout(row)?.clipped).toBe(false);
    await app.keyboard.press("e");
    await app.waitFor("text:河畔观察手记 · 17 篇");
    if (unread) expect(app.shows("id:stream-article-article-0")).toBe(false);
  });
}
