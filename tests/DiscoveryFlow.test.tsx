/**
 * [INPUT]: SubscriptionManagement 提供目录故障、单条退订与试读的离线宿主。
 * [OUTPUT]: 核对小红书精读返回的原列表和位置。核对媒体语言、AI 和视频筛选。核对博客筛选总数、翻页与重试。验证分类独立恢复、固定搜索栏、筛选重置、退订确认与失败重试。
 * [POS]: 探索发现的端到端回归。只修改测试宿主的内存清单。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

async function discover(storage: Record<string, string> = {}, pause = false) {
  const app = await open("./SubscriptionManagement.tsx", { platform: "macos", locale: "zh-CN", storage, ...(pause ? { clock: {} } : {}) });
  await app.waitFor("id:sidebar-discover-btn");
  await app.press("id:sidebar-discover-btn");
  await app.waitFor("id:discover-header");
  return app;
}

test("节目目录离线时栏目仍可浏览，单独重试后恢复节目", async () => {
  using app = await discover({ "test.directory": "retry" });
  await app.waitFor("id:discover-overview-media-failed");
  expect(app.shows("id:discover-qiaomu-col-Newsletter")).toBe(true);
  await app.press("id:discover-tab-media");
  await app.waitFor("id:discover-picks-retry");
  await app.press("id:discover-picks-retry");
  await app.waitFor("text:恢复的本地节目");
  expect(app.shows("id:discover-picks-failed")).toBe(false);
  await app.press("id:discover-tab-overview");
  await app.waitFor("text:恢复的本地节目");
  expect(app.shows("id:discover-overview-media-failed")).toBe(false);
});

test("滚动、跨栏目与搜索恢复原位，清空筛选可继续键入", async () => {
  using app = await discover();
  await app.setViewport(980, 640);
  const header = "id:discover-header";
  const anchor = "id:discover-qiaomu-col-Newsletter";
  const search = "id:discover-search-input";
  await app.waitFor(anchor);
  await app.wait(220);
  const headerTop = app.layout(header)!.y;
  const before = app.layout(anchor)!.y;
  await app.scroll("id:discover-scroll", 254);
  await app.wait(330);
  const scrolled = app.layout(anchor)!.y;
  expect(before - scrolled > 90).toBe(true);
  expect(app.layout(header)!.y).toBe(headerTop);
  await app.press("id:discover-tab-qiaomu");
  const filter = "id:discover-qiaomu-filter-input";
  await app.type(filter, "不存在的源");
  await app.waitFor("id:discover-columns-reset");
  await app.press("id:discover-columns-reset");
  expect(app.value(filter)).toBe("");
  await app.type(filter, "x");
  await app.press(filter + "-clear");
  await app.keyboard.press("a");
  expect(app.value(filter)).toBe("a");
  await app.press("id:discover-tab-overview");
  await app.wait(340);
  expect(Math.abs(app.layout(anchor)!.y - scrolled) < 6).toBe(true);
  await app.keyboard.press("mod+f");
  await app.keyboard.press("z");
  expect(app.value(search)).toBe("z");
  await app.keyboard.press("escape");
  await app.wait(340);
  expect(app.value(search)).toBe("");
  expect(Math.abs(app.layout(anchor)!.y - scrolled) < 6).toBe(true);
});

test("小红书精读用按钮和快捷键返回同一批笔记与滚动位置", async () => {
  using app = await discover({ "test.directory": "xhs" });
  await app.setViewport(1080, 720);
  const scope = "id:discover-ei-chip-xiaohongshu";
  const search = "id:discover-search-input";
  const note = "text:露营 第1批笔记 5";
  await app.waitFor(scope);
  await app.press(scope);
  await app.type(search, "露营");
  await app.waitFor(note);
  await app.wait(200);
  const top = app.layout(note)!.y;
  await app.scroll("id:discover-scroll", 320);
  await app.wait(330);
  const y = app.layout(note)!.y;
  expect(top - y > 100).toBe(true);
  for (const shortcut of [true, false]) {
    await app.press(note);
    await app.waitFor("id:article-preview-banner");
    if (shortcut) await app.keyboard.press("mod+[");
    else await app.press("text:← 返回搜索结果");
    await app.waitFor(note);
    await app.wait(330);
    expect(app.value(search)).toBe("露营");
    expect(app.accessibility(scope)?.selected).toBe(true);
    expect(Math.abs(app.layout(note)!.y - y) < 6).toBe(true);
  }
  await app.press("id:discover-search-clear");
  expect(app.shows(note)).toBe(false);
  await app.type(search, "徒步");
  await app.waitFor("text:徒步 第2批笔记 0");
});

test("小红书换词后迟到的笔记不打断新搜索", async () => {
  using app = await discover({ "test.directory": "xhs" });
  await app.waitFor("id:discover-ei-chip-xiaohongshu");
  await app.press("id:discover-ei-chip-xiaohongshu");
  await app.type("id:discover-search-input", "露营");
  await app.waitFor("text:露营 第1批笔记 0");
  await app.press("text:露营 第1批笔记 0");
  await app.press("id:discover-search-clear");
  await app.type("id:discover-search-input", "骑行");
  await app.waitFor("text:骑行 第2批笔记 0");
  expect(app.shows("id:article-preview-banner")).toBe(false);
});

test("空目录可以直接进入搜索", async () => {
  using app = await discover();
  await app.press("id:discover-tab-media");
  await app.waitFor("id:discover-picks-search");
  await app.press("id:discover-picks-search");
  await app.keyboard.press("s");
  expect(app.value("id:discover-search-input")).toBe("s");
  await app.keyboard.press("escape");
  await app.press("id:discover-tab-blogs");
  await app.waitFor("id:blog-search-empty");
});

test("媒体筛选区分节目语种、译名、视频和 Daily 中的 ai", async () => {
  using app = await discover({ "test.directory": "topics" });
  await app.press("id:discover-tab-media");
  await app.waitFor("text:3 档精选节目");
  for (const [topic, name] of [
    ["中文", "中文节目"], ["视频", "技术讲堂 · Engineering"],
    ["科学", "每日科学 · Daily"], ["AI", "技术讲堂 · Engineering"],
  ]) {
    const id = `id:discover-media-topic-${topic}`;
    await app.press(id);
    await app.waitFor("text:1 档精选节目");
    await app.waitFor("text:" + name);
    expect(app.accessibility(id)?.selected).toBe(true);
  }
  await app.press("id:discover-media-topic-全部");
  await app.waitFor("text:3 档精选节目");
});

test("博客保留匹配总数，按偏移翻页，失败时重试同一页", async () => {
  using app = await discover({ "test.directory": "blog-pages" });
  await app.press("id:discover-tab-blogs");
  const filter = "id:discover-blogs-filter-input";
  const more = "id:discover-blogs-load-more";
  await app.waitFor("text:加载更多博客（已显示 80 / 245）");
  await app.type(filter, "技术");
  await app.waitFor("text:匹配到 163 个独立博客");
  await app.waitFor("text:加载更多博客（已显示 80 / 163）");
  await app.press(more);
  await app.waitFor("text:加载失败，重试（已显示 80 / 163）");
  await app.press(more);
  await app.waitFor("text:加载更多博客（已显示 160 / 163）");
  await app.press(more);
  await app.wait(240);
  expect(app.shows(more)).toBe(false);
  expect(app.shows("text:匹配到 163 个独立博客")).toBe(true);
});

test("组合筛选无结果时只需一次点击即可恢复全部订阅", async () => {
  using app = await discover();
  await app.press("id:discover-tab-manage");
  const show = "id:discover-remove-show-show-1";
  await app.waitFor(show);
  await app.press("id:discover-manage-media");
  expect(app.accessibility("id:discover-manage-media")?.selected).toBe(true);
  expect(app.shows("id:discover-remove-feed-rss-simon")).toBe(false);
  await app.type("id:discover-manage-filter", "simon");
  await app.waitFor("id:discover-manage-reset");
  await app.press("id:discover-manage-reset");
  await app.waitFor(show);
  expect(app.accessibility("id:discover-manage-all")?.selected).toBe(true);
  expect(app.value("id:discover-manage-filter")).toBe("");
  expect(app.shows("id:discover-remove-feed-rss-simon")).toBe(true);
});

test("节目退订可按 Esc 取消，写入中禁止重复操作", async () => {
  using app = await discover({}, true);
  await app.press("id:discover-tab-manage");
  const show = "id:discover-remove-show-show-1";
  const confirm = "id:subscription-remove-confirm";
  await app.press(show);
  await app.waitFor(confirm);
  expect(app.shows("text:已转写的单集会保留，未转写的单集将被移除。此操作无法撤销。")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows(confirm)).toBe(false);
  expect(app.shows(show)).toBe(true);
  await app.press(show);
  await app.press(confirm);
  expect(app.accessibility(confirm)?.disabled).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows(confirm)).toBe(true);
  await app.wait(1050);
  await app.waitFor("text:已移除节目订阅");
  expect(app.shows(show)).toBe(false);
  expect(app.shows(confirm)).toBe(false);
});

test("订阅源退订失败保留确认框，成功后只移除目标", async () => {
  using app = await discover({ "test.remove": "retry" });
  await app.press("id:discover-tab-manage");
  const source = "id:discover-remove-feed-rss-simon";
  const confirm = "id:subscription-remove-confirm";
  await app.press(source);
  await app.press(confirm);
  await app.waitFor("id:subscription-remove-failed");
  expect(app.shows(source)).toBe(true);
  await app.press(confirm);
  await app.waitFor("text:已取消 RSS 订阅（收藏文章已保留）");
  expect(app.shows(source)).toBe(false);
  expect(app.shows("id:discover-remove-feed-soc-x-noisy")).toBe(true);
  expect(app.shows(confirm)).toBe(false);
});
