/**
 * [INPUT]: BookChatScroll 的分段首答、真实滚动容器和回底按钮。
 * [OUTPUT]: 核对听写取消后的原稿。确认回底操作不遮住回答。核对流式跟随、手动上翻、首答保存和结束后的自由滚动。
 * [POS]: 电子书伴读回归。只读取界面布局，不依赖滚动控制器的内部状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

test("电子书伴读 · 上翻后首答保存不回弹，主动回底继续跟随", async () => {
  using app = await open("./BookChatScroll.tsx", {
    platform: "macos", locale: "zh-CN", width: 520, height: 700, reducedMotion: true,
  });
  const scroll = "id:book-chat-scroll";
  const jump = "id:book-chat-jump-bottom";
  const stream = () => app.layout("id:book-chat-stream")!;
  const distance = () => {
    const frame = app.layout(scroll)!;
    return app.layout("id:book-chat-bottom")!.y - frame.y - frame.height;
  };
  async function until(stage: string, predicate: () => boolean) {
    try {
      await app.waitUntil(predicate);
    } catch {
      const gap = distance();
      try { await app.screenshot(".nsh/book-chat-" + stage + ".png"); } catch {}
      throw new Error(stage + " 距离末尾 " + gap + "，节高 " + app.layout("id:book-chat-stream")?.height);
    }
  }
  const scrollUp = async () => {
    try {
      await app.wheel(scroll, { y: -560 });
    } catch (error) {
      if ((error as { code?: string })?.code !== "ERR_NSH_TEST_UNSUPPORTED") throw error;
      await app.scroll(scroll, -560);
    }
    await until("browse", () => distance() > 180);
    await app.wait(380);
    expect(distance()).toBeGreaterThan(180);
  };

  await app.waitFor("id:ai-voice-mic");
  await app.press("id:ai-voice-mic");
  await app.waitFor("id:ai-voice-recording");
  await app.press("id:ai-voice-cancel");
  await app.waitFor("id:ai-composer-send");
  expect(app.value("id:ai-composer-input")).toBe("请提炼本章要点");
  expect(app.storage()["voice.finished"]).toBeUndefined();
  await app.press("id:ai-composer-send");
  await app.waitFor(jump);
  await until("initial", () => distance() > 240);
  await app.press(jump);
  await until("follow", () => distance() < 40);
  const firstHeight = stream().height;
  await app.press("id:extend-summary");
  await until("append", () => stream().height > firstHeight + 240 && distance() < 40);

  await scrollUp();
  const reading = stream();
  await app.press("id:extend-summary");
  await until("browse-append", () => stream().height > reading.height + 240);
  expect(Math.abs(stream().y - reading.y)).toBeLessThan(4);

  await app.press("id:finish-summary");
  await app.waitFor("text:本章提炼");
  // 等会话恢复的两次延后定位都结束，再验证未跳到末屏。
  await app.wait(380);
  expect(distance()).toBeGreaterThan(180);
  const jumpPosition = app.layout(jump)!;
  expect(jumpPosition.y + jumpPosition.height).toBeLessThanOrEqual(app.layout(scroll)!.y);
  try { await app.screenshot(".nsh/book-chat-manual-position.png"); }
  catch (error) {
    if (!String(error).includes("a screenshot needs a real platform")) throw error;
  }
  await app.press(jump);
  await until("return", () => distance() < 40);
  await scrollUp();
}, 30000);
