/**
 * [INPUT]: depends on expect, open, test from "nsh/test" and ./AiAnswerSelection.tsx fixture
 * [OUTPUT]: verifies all three AiAnswerSelectionPill actions (引用追问 / 存笔记 / 复制) execute cleanly under hover and fast focus-loss clear races, and outside press dismisses the pill
 * [POS]: Headless NSH UI regression suite for Q&A answer selection floating toolbar
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

const SAMPLE = "反模式就是那种看起来像标准写法的坑。";

test("问答选区浮条在悬停或快速失焦后点击引用追问、存笔记和复制均正常生效，点外部立即收起", async () => {
  using app = await open("./AiAnswerSelection.tsx", {
    platform: "macos",
    locale: "zh-CN",
    width: 640,
    height: 480,
  });

  // 1. Hover pill -> underlying TextView clears selection while hovered -> wait past 260ms -> click 引用追问
  await app.press("id:seed-and-clear-soon");
  await app.waitFor("id:ai-selection-quote");
  await app.hover("id:ai-selection-quote");
  await app.wait(360);
  expect(app.shows("id:ai-selection-quote")).toBe(true);
  await app.press("id:ai-selection-quote");
  await app.waitFor(`text:quoted:${SAMPLE}`);
  expect(app.shows("id:ai-answer-selection-pill")).toBe(false);

  // 2. Fast click race without prior hover: clear fires, click lands inside grace window -> 存笔记
  await app.press("id:seed-and-fast-clear");
  await app.waitFor("id:ai-selection-save-note");
  await app.wait(30);
  expect(app.shows("id:ai-selection-save-note")).toBe(true);
  await app.press("id:ai-selection-save-note");
  await app.waitFor(`text:noted:${SAMPLE}`);
  expect(app.shows("id:ai-answer-selection-pill")).toBe(false);

  // 3. Copy action writes selected text to clipboard and dismisses pill
  await app.press("id:seed-and-clear-soon");
  await app.waitFor("id:ai-selection-copy");
  await app.hover("id:ai-selection-copy");
  await app.wait(360);
  expect(app.shows("id:ai-selection-copy")).toBe(true);
  await app.press("id:ai-selection-copy");
  await app.waitUntil(() => app.clipboard() === SAMPLE);
  expect(app.shows("id:ai-answer-selection-pill")).toBe(false);

  // 4. Outside press closes pill immediately
  await app.press("id:seed-selection");
  await app.waitFor("id:ai-selection-quote");
  await app.press("id:outside-area");
  await app.waitUntil(() => !app.shows("id:ai-answer-selection-pill"));
});
