/**
 * [INPUT]: NSH 测试窗口提供原生布局、截图和当前视口。
 * [OUTPUT]: 通过输入框发起本地练习。核对控件边界和可见性。等待滚动定位后再操作摘录。保留原生截图并返回是否已截图。
 * [POS]: 助理练习与会话的跨平台布局断言。无窗口的回归仅跳过截图。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, type open } from "nsh/test";

type App = Awaited<ReturnType<typeof open>>;
export async function requestStudy(app: App, text = "今日建议") {
  await app.waitFor("id:ai-composer-input");
  await app.type("id:ai-composer-input", text);
  await app.waitFor("id:ai-composer-send");
  await app.press("id:ai-composer-send");
}

export async function shot(app: App, name: string) {
  try {
    await app.screenshot(".nsh/assistant-" + name + ".png");
    return true;
  } catch (error) {
    if (!String(error).includes("a screenshot needs a real platform")) throw error;
    return false;
  }
}

export function fits(app: App, name: string, width: number) {
  const frame = app.layout("id:assistant-" + name)!;
  expect(frame).toBeTruthy();
  if (frame.hidden || frame.clipped) throw new Error(name + " " + JSON.stringify(frame));
  expect(frame.x).toBeGreaterThanOrEqual(-0.5);
  expect(frame.x + frame.width).toBeLessThanOrEqual(width + 0.5);
}

export function visible(app: App, id: string) {
  const box = app.layout(`id:${id}`);
  return box && !box.hidden && !box.clipped ? box : undefined;
}

export async function settled(app: App, id: string) {
  let previous: number | undefined;
  let matches = 0;
  await app.waitUntil(() => {
    const y = visible(app, id)?.y;
    matches = y !== undefined && y === previous ? matches + 1 : 0;
    previous = y;
    return matches >= 3;
  });
}
