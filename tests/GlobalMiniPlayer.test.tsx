/**
 * [INPUT]: 挂载 GlobalMiniPlayer.tsx 离线窗口并监控 NSH 无头音频命令。
 * [OUTPUT]: 验证播客时间戳原地起播、同集二次跳转复用同一播放器、倍速切换、主动关闭销毁，以及与早报音频的互斥。
 * [POS]: 全局迷你播控条的集成回归测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

const launch = () =>
  open("./GlobalMiniPlayer.tsx", {
    platform: "macos",
    locale: "zh-CN",
    width: 960,
    height: 640,
    clock: {},
  });

test("播客时间戳原地起播、同集跳转不重开、主动关闭隐藏", async () => {
  using app = await launch();
  await app.waitFor("id:trigger-play-708");
  expect(app.shows("id:global-mini-player")).toBe(false);

  await app.press("id:trigger-play-708");
  await app.waitFor("id:global-mini-player");
  await app.waitFor("text:00:18");
  await app.waitFor("text:01:00");
  expect(app.audio().filter((a) => a.command === "open").length).toBe(1);
  expect(app.audio().filter((a) => a.command === "seek").at(-1)?.position).toBe(18);

  // 同集二次点击时间戳：直接 seek，不重新 open AudioPlayer
  await app.press("id:trigger-play-1024");
  await app.waitFor("text:00:41");
  await app.waitFor("text:01:00");
  expect(app.audio().filter((a) => a.command === "open").length).toBe(1);
  expect(app.audio().filter((a) => a.command === "seek").at(-1)?.position).toBe(41);

  // 倍速按钮循环
  await app.waitFor("text:1x");
  await app.press("id:global-mini-rate");
  await app.waitFor("text:1.25x");

  // 收起为悬浮球再展开
  await app.press("id:global-mini-collapse");
  await app.waitFor("id:global-mini-orb");
  await app.press("id:global-mini-orb");
  await app.waitFor("id:global-mini-close");

  // 主动关闭销毁
  await app.press("id:global-mini-close");
  await app.waitUntil(() => !app.shows("id:global-mini-player"));
});

test("播客播放与今日早报互斥（启动早报自动关闭播客悬浮条）", async () => {
  using app = await launch();
  await app.waitFor("id:trigger-play-708");
  await app.press("id:trigger-play-708");
  await app.waitFor("id:global-mini-player");

  await app.press("id:trigger-briefing");
  await app.waitFor("id:briefing-mini-player");
  expect(app.shows("id:global-mini-player")).toBe(false);
});
