/**
 * [INPUT]: 宿主事件控制乱序回包。Edition 挂载含两期数据的 SipShell。使用 NSH 窗口坐标和无障碍状态。
 * [OUTPUT]: 核对推荐反馈、速览跨期、窄窗操作和打开失败。验证换篇续译、精编失败仍补译、保留已读、翻期防串与登录引导。复现窄窗首屏、迟到精编、换篇切期、写入失败与目录返回位置。
 * [POS]: 验证 UI 与简报会话的组合。SQLite 回归由 rss_briefing 覆盖。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { open, test, expect } from "nsh/test";

const launch = (storage:Record<string,string>={}) => open("./Edition.tsx",{
  platform:"macos", locale:"zh-CN", width:1320, height:840, storage,
});
type WindowTest = Awaited<ReturnType<typeof launch>>;
const visit = async (app:WindowTest)=>{
  await app.waitFor("id:sidebar-for-you-btn");
  await app.press("id:sidebar-for-you-btn");
  await app.waitFor("id:briefing-open-1");
};
const read = "id:briefing-read-1";
const all = "id:brief-read-all";
const back = "id:briefing-reader-back-btn";
const row = "id:brief-row-2026-12-20-b0";

test("简报 · 旧缓存不再重复标题，窄窗首屏可读三篇，已读不靠颜色区分",async()=>{
  using app=await launch();
  await visit(app);
  await app.setViewport(980,640);
  await app.wait(150);
  expect(app.shows("text:多源通讯交叉聚焦：深度精读、深度精读、深度精读")).toBe(false);
  for (const index of [1,2,3]) {
    const frame=app.layout("id:briefing-cta-"+index)!;
    expect(frame.y + frame.height).toBeLessThan(640);
    expect(frame.x + frame.width).toBeLessThan(980);
  }
  expect(app.accessibility(read)?.selected).toBe(false);
  expect(app.accessibility("id:briefing-read-2")?.selected).toBe(true);
  await app.press(read);
  await app.wait(180);
  expect(app.accessibility(read)?.selected).toBe(true);
  await app.press(read);
  await app.wait(180);
  expect(app.accessibility(read)?.selected).toBe(false);
});

test("简报 · 切到往期后，较早的换篇响应不得覆盖当前期",async()=>{
  using app=await launch();
  await visit(app);
  await app.press("id:briefing-replace-1");
  await app.press("id:briefing-prev");
  await app.waitFor("text:走进冬日的山林");
  await app.wait(500);
  expect(app.shows("id:briefing-replace-1")).toBe(false);
  expect(app.shows("text:一座桥的诞生")).toBe(false);
  await app.press("id:daily-briefing-refresh-btn");
  await app.waitFor("id:briefing-replace-1");
});

test("简报 · 精读单篇和速览整批失败后恢复原状态，后台精编不打断已经开始的阅读",async()=>{
  using app=await open("./Edition.tsx", {
    platform:"macos", locale:"zh-CN", width:1320, height:840, host:{},
    storage:{"issue.reject":"yes","issue.late":"yes"},
  });
  await visit(app);
  await app.press(read);
  await app.waitUntil(() => app.accessibility(read)?.selected === true);
  await app.host.send("edition.rejectOne");
  await app.waitUntil(() => app.accessibility(read)?.selected === false);
  await app.press("id:brief-unread");
  await app.press(all);
  await app.waitFor("id:brief-show-all");
  await app.host.send("edition.late");
  await app.waitUntil(() => app.storage()["issue.lateDone"] === "yes");
  expect(app.shows("id:brief-show-all")).toBe(true);
  await app.host.send("edition.rejectAll");
  await app.waitFor("id:brief-open-2026-12-20-b0");
  expect(app.shows("id:brief-show-all")).toBe(false);
  expect(app.shows("text:过期精编")).toBe(false);
  expect(app.shows("id:brief-open-2026-12-20-b0")).toBe(true);
});

test("简报 · 目录打开正文后返回原行，已读过滤清空还有入口",async()=>{
  using app=await launch();
  await visit(app);
  await app.press("id:brief-scan");
  await app.waitFor(row);
  await app.press(row);
  await app.scroll("id:briefing-scroll",520);
  await app.wait(160);
  const y=app.layout(row)!.y;
  expect(y).toBeLessThan(420);
  await app.press("id:brief-cta-2026-12-20-b0");
  await app.waitFor(back);
  await app.wait(200);
  await app.press(back);
  await app.waitFor(row);
  await app.wait(220);
  expect(Math.abs(y-app.layout(row)!.y)).toBeLessThan(12);
  expect(app.accessibility("id:brief-scan")?.selected).toBe(true);
  expect(app.accessibility(row)?.selected).toBe(true);
  expect(app.accessibility("id:brief-read-2026-12-20-b0")?.selected).toBe(true);
  await app.press("id:brief-unread");
  await app.press(all);
  await app.waitFor("id:brief-show-all");
  await app.press("id:brief-show-all");
  await app.waitFor(row);
  expect(app.accessibility("id:brief-unread")?.selected).toBe(false);
});

test("简报 · 打开正文失败不记已读",async()=>{
  using app=await launch({"issue.article-error":"yes"});
  await visit(app);
  await app.press("id:briefing-cta-1");
  await app.waitFor(back);
  await app.wait(240);
  expect(app.storage()["issue.event.1"]).toBe(undefined);
  await app.press(back);
  await app.waitFor(read);
  expect(app.accessibility(read)?.selected).toBe(false);
});

test("简报 · 首次加载失败提供重试，不误报今天没有内容",async()=>{
  using app=await launch({"issue.error":"yes"});
  await app.waitFor("id:sidebar-for-you-btn");
  await app.press("id:sidebar-for-you-btn");
  await app.waitFor("id:briefing-retry");
  expect(app.shows("text:今日暂无新内容")).toBe(false);
});

test("简报 · 冷启动先等后台结果，未使用模型的本地版本也能显示",async()=>{
  using app=await launch({"issue.cold":"warm"});
  await app.waitFor("id:sidebar-for-you-btn");
  await app.press("id:sidebar-for-you-btn");
  await app.wait(100);
  expect(app.shows("id:briefing-discover")).toBe(false);
  await app.waitFor("id:briefing-cta-1");
  expect(app.shows("id:briefing-reload")).toBe(false);
});

test("简报 · 空刊可直接打开探索发现",async()=>{
  using app=await launch({"issue.cold":"empty"});
  await app.waitFor("id:sidebar-for-you-btn");
  await app.press("id:sidebar-for-you-btn");
  await app.waitFor("id:briefing-discover");
  await app.press("id:briefing-discover");
  await app.wait(150);
  expect(app.shows("id:briefing-discover")).toBe(false);
  expect(app.accessibility("id:sidebar-discover-btn")?.selected).toBe(true);
});

test("简报 · 下一篇遵循屏幕上的分组顺序，不会跨到相邻分组",async()=>{
  using app=await launch();
  await visit(app);
  await app.press("id:brief-unread");
  await app.press("id:brief-open-2026-12-20-b0");
  await app.waitFor("id:briefing-next-article");
  await app.waitFor("text:速览 1 / 10");
  await app.wait(170);
  await app.press("id:briefing-next-article");
  await app.waitFor("text:速览 2 / 10");
  await app.wait(200);
  await app.press(back);
  await app.waitFor("id:brief-unread");
  expect(app.shows("id:brief-open-2026-12-20-b2")).toBe(false);
  expect(app.shows("id:brief-open-2026-12-20-b1")).toBe(true);
});

test("更多推荐 · 反馈失败后恢复按钮和隐藏的内容",async()=>{
  using app=await launch({"issue.feedback":"reject"});
  await visit(app);
  await app.press("text:更多推荐");
  await app.waitFor("id:feed-more-a");
  await app.press("id:feed-more-a");
  await app.wait(100);
  expect(app.accessibility("id:feed-more-a")?.selected).toBe(false);
  await app.press("id:feed-hide-a");
  await app.wait(160);
  expect(app.shows("id:feed-hide-a")).toBe(true);
});

test("简报 · 登录失效后仍接收中文，保留原题和读过的标记",async()=>{
  using app=await launch({"issue.translation":"auth"});
  await visit(app);
  await app.press(read);
  await app.waitFor("id:briefing-ai-settings");
  expect(app.shows("text:重新登录")).toBe(true);
  expect(app.shows("text:本周论文精选")).toBe(true);
  expect(app.shows("text:Top papers of the week")).toBe(true);
  expect(app.shows("text:高效工作的新方法。")).toBe(true);
  expect(app.accessibility(read)?.selected).toBe(true);
  expect(app.shows("id:briefing-translate")).toBe(false);
});

test("简报 · 精编请求断开后独立补译，不重选文章",async()=>{
  using app=await launch({"issue.translation":"offline"});
  await visit(app);
  await app.waitFor("text:本周论文精选");
  expect(app.shows("text:高效工作的新方法。")).toBe(true);
  expect(app.shows("id:briefing-ai-settings")).toBe(false);
  expect(app.shows("id:briefing-translate")).toBe(false);
});

test("简报 · 旧精编缺句只补译，首批失败可原位再试",async()=>{
  using app=await launch({"issue.translation":"retry"});
  await visit(app);
  await app.waitFor("text:补译中文");
  await app.press("id:briefing-translate");
  await app.waitFor("text:本周论文精选");
  expect(app.shows("id:briefing-translate")).toBe(false);
  expect(app.shows("id:briefing-ai-settings")).toBe(false);
});

test("简报 · 补译未完成就换篇，只替换指定位置并自动补译新文章", async()=>{
  using app=await launch({"issue.translation":"swap"});
  await visit(app);
  await app.waitFor("id:briefing-translate");
  await app.press("id:briefing-replace-1");
  await app.waitFor("text:Building a Bridge");
  await app.waitFor("text:一座桥的诞生");
  expect(app.shows("text:本周论文精选")).toBe(true);
  expect(app.shows("id:briefing-translate")).toBe(false);
});

test("简报 · 正在补译时切到往期不会串入新译文",async()=>{
  using app=await launch({"issue.translation":"cached"});
  await visit(app);
  await app.press("id:briefing-prev");
  await app.waitFor("text:走进冬日的山林");
  await app.wait(320);
  expect(app.shows("text:本周论文精选")).toBe(false);
  expect(app.shows("id:briefing-translate")).toBe(false);
});


const quickId = "2026-12-20-b0";
const more = "id:brief-more-" + quickId;
const fewer = "id:brief-mute-" + quickId;

test("速览 · 窄窗写入确认前不勾选，失败后可重试，原位阅读返回保留偏好", async () => {
  using app = await launch({"issue.feedback":"retry"});
  await visit(app);
  await app.setViewport(980,640);
  await app.waitFor(more);
  await app.wait(120);
  const left = app.layout(more)!, right = app.layout(fewer)!;
  expect(left.width).toBeGreaterThan(20);
  expect(left.x + left.width <= right.x).toBe(true);
  expect(app.layout("id:brief-cta-" + quickId)!.x).toBeLessThan(980);
  await app.press(more);
  await app.waitUntil(() => Boolean(app.storage()["issue.event.1"]));
  expect(app.accessibility(more)?.selected).toBe(false);
  expect(app.accessibility(fewer)?.disabled).toBe(true);
  await app.waitUntil(() => !app.accessibility(more)?.disabled);
  expect(app.accessibility(more)?.selected).toBe(false);
  await app.press(more);
  await app.waitUntil(() => !!app.accessibility(more)?.selected);
  const event = JSON.parse(app.storage()["issue.event.2"]!);
  expect(event.itemKind).toBe("article");
  expect(event.sourceId).toBe("");
  expect(event.eventType).toBe("more_like");
  expect(event.metaText).toContain("城市湿地观鸟地图上线 从一段");
  await app.press("id:brief-cta-" + quickId);
  await app.waitFor(back);
  await app.waitUntil(() => Boolean(app.storage()["issue.event.3"]));
  const opened = JSON.parse(app.storage()["issue.event.3"]!);
  expect(opened.eventType).toBe("open");
  expect(opened.sourceId).toBe("source");
  await app.press(back);
  await app.waitFor(more);
  expect(app.accessibility(more)?.selected).toBe(true);
});

test("速览 · 切期丢弃旧回执，返回后不把展示名称当来源编号", async () => {
  using app = await launch({"issue.feedback":"slow"});
  await visit(app);
  await app.press(fewer);
  await app.waitUntil(() => Boolean(app.storage()["issue.event.1"]));
  expect(app.accessibility(fewer)?.selected).toBe(false);
  const event = JSON.parse(app.storage()["issue.event.1"]!);
  expect(event.eventType).toBe("not_interested");
  expect(event.value).toBe(1);
  expect(event.sourceId).toBe("");
  await app.press("id:briefing-prev");
  await app.waitFor("text:走进冬日的山林");
  await app.press("id:daily-briefing-refresh-btn");
  await app.waitFor(fewer);
  await app.wait(800);
  expect(app.accessibility(fewer)?.selected).toBe(false);
});

test("更多推荐 · 换批后相同编号不受旧回执影响", async () => {
  using app = await launch({"issue.feedback":"slow"});
  await visit(app);
  await app.press("text:更多推荐");
  await app.waitFor("id:feed-hide-a");
  await app.press("id:feed-hide-a");
  await app.waitUntil(() => Boolean(app.storage()["issue.event.1"]));
  expect(app.shows("id:feed-hide-a")).toBe(true);
  await app.press("text:换一批");
  await app.wait(850);
  expect(app.shows("id:feed-hide-a")).toBe(true);
  expect(app.accessibility("id:feed-hide-a")?.disabled).toBe(false);
});
