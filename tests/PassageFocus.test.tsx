/**
 * [INPUT]: ReaderScale 在载入后的首次轮询投递带划线编号的打开请求。
 * [OUTPUT]: 验证切文后定位到第 76 段，排除前面 18 处相同的引文。
 * [POS]: 覆盖浏览器回执经窗口轮询、栏目切换到原生正文滚动的链路。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

test("从网页进入 Sip，直接落到百段长文中选中的那一次", async () => {
  using app = await open("./ReaderScale.tsx", {
    platform: "windows", locale: "zh-CN", width: 1180, height: 720, clock: {},
    storage: { "audit.size": "12", "audit.long": "1", "audit.clip": "1" },
  });
  await app.setViewport(1180, 720);
  await app.waitFor("id:article-document");
  for (let i = 0; i < 5; i++) await app.wait(1100);
  await app.waitUntil(() => app.count("id:stream-article-article-0") === 0 && app.shows("id:stream-article-article-1"));
  await app.wait(250);
  try { await app.screenshot(".nsh/passage-landing.png"); }
  catch (error) {
    if (!String(error).includes("a screenshot needs a real platform")) throw error;
  }
  const doc = app.layout("id:article-document")!;
  const location = (app.layout("id:article-scroll")!.y - doc.y) / doc.height;
  expect(location).toBeGreaterThan(0.62);
  expect(location).toBeLessThan(0.8);
});
