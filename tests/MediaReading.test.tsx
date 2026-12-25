/**
 * [INPUT]: Player 合成节目、标签保存请求与 NSH 窗口几何。
 * [OUTPUT]: 核对换位后的听写草稿。验证三项独立开关、回读与当前页回退。检查五标签窄栏、换位和专注往返。
 * [POS]: 覆盖伴读栏与播放器的协作，不依赖外部视频或 AI。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test, type App } from "nsh/test";
import { readMediaTabs, visibleMediaTab } from "../src/store/mediaReading";

function player(storage: Record<string,string> = {}, locale = "zh-CN") {
  return open("./Player.tsx", {platform:"macos", width:1480, height:840, locale, storage, clock:{}});
}
const panel = "id:media-companion", stage = "id:media-stage";
const swap = "id:media-swap", focus = "id:media-focus", menu = "id:media-tab-menu";
const tab = (name: string) => "id:media-tab-" + name;
const option = (name: string) => "id:media-option-" + name;
const optional = ["deep","cards","guide"];
const allTabs = ["transcript","deep","chat","cards","guide"];
const preference = "media.tabs";

function expectTabs(app: App, enabled: string[]) {
  for (const id of ["transcript","chat"]) expect(app.shows(tab(id))).toBe(true);
  for (const id of optional) expect(app.shows(tab(id))).toBe(enabled.includes(id));
}

async function toggle(app: App, id: string, expected: string[]) {
  expect(app.accessibility(option(id))?.disabled).not.toBe(true);
  await app.press(option(id));
  await app.waitUntil(() => app.storage()[preference] === JSON.stringify(expected));
  for (const name of optional) {
    expect(app.accessibility(option(name))?.checked).toBe(String(expected.includes(name)));
  }
}

test("伴读偏好保留缺省和八种开关组合，去重并忽略未知标签", () => {
  expect(readMediaTabs(undefined)).toEqual(["deep","cards"]);
  for (let mask = 0; mask < 8; mask++) {
    const enabled = optional.filter((_,i) => mask & (1 << i));
    expect(readMediaTabs([...enabled].reverse().concat(enabled,"chat","bad"))).toEqual(enabled);
  }
  expect(visibleMediaTab("deep", [], false)).toBe("chat");
  expect(visibleMediaTab("guide", ["deep","cards"], false)).toBe("deep");
  expect(visibleMediaTab("cards", ["deep"], true)).toBe("transcript");
});

test("换位带着栏宽，分隔线跟随，专注与画面逐层退出", async () => {
  using app = await player();
  await app.waitFor(tab("deep"));
  const order = ["transcript","deep","chat","cards"].map(id => app.layout(tab(id))!.x);
  expect(order).toEqual([...order].sort((a,b) => a-b));
  expect(app.shows(tab("guide"))).toBe(false);
  const width = () => app.layout(panel)!.width;
  const before = width();
  expect(app.layout(panel)!.x).toBeGreaterThan(app.layout(stage)!.x);
  await app.press(tab("deep"));
  await app.press(swap);
  await app.wait(220);
  expect(app.layout(panel)!.x).toBeLessThan(app.layout(stage)!.x);
  expect(width()).toBe(before);
  await app.drag("id:splitter-media", {x:48});
  expect(width()).toBeGreaterThan(before);
  const resized = width();
  await app.press(focus);
  await app.wait(220);
  expect(Math.abs(app.layout(panel)!.x+width()/2-740)).toBeLessThan(2);
  expect(app.shows("id:splitter-media")).toBe(false);
  expect(app.shows("id:media-focus-bar")).toBe(true);
  expect(app.layout("id:media-focus-bar")!.y).toBeGreaterThanOrEqual(app.layout(panel)!.height);
  await app.press("id:media-focus-video");
  expect(app.layout(stage)!.x).toBeGreaterThanOrEqual(app.layout(panel)!.x+width());
  expect(app.layout("id:video-frame")!.height).toBeGreaterThan(80);
  await app.keyboard.press("escape");
  expect(app.accessibility("id:media-focus-video")?.selected).toBe(false);
  await app.keyboard.press("escape");
  expect(width()).toBe(resized);
  expect(app.accessibility(tab("deep"))?.selected).toBe(true);
  expect(app.layout(panel)!.x).toBeLessThan(app.layout(stage)!.x);
  await app.press(swap);
  await app.drag("id:splitter-media", {x:32});
  expect(width()).toBeLessThan(resized);
});

test("前台可直接开启导读，重开后五项并存，关闭当前标签回到字幕", async () => {
  using app = await player();
  await app.waitFor(tab("deep"));
  await app.press(menu);
  await toggle(app,"guide",optional);
  await app.keyboard.press("escape");
  expectTabs(app,optional);
  using restored = await player({[preference]:app.storage()[preference]!});
  await restored.waitFor(tab("guide"));
  expectTabs(restored,optional);
  await restored.press(tab("guide"));
  expect(restored.accessibility(tab("guide"))?.selected).toBe(true);
  await restored.press(menu);
  await toggle(restored,"guide",["deep","cards"]);
  await restored.keyboard.press("escape");
  expectTabs(restored,["deep","cards"]);
  expect(restored.accessibility(tab("transcript"))?.selected).toBe(true);
});

test("后台和前台共享三项开关，全关保留字幕和问答，再次全开不丢标签", async () => {
  using app = await player({[preference]:"[]"});
  await app.waitFor(tab("transcript"));
  expectTabs(app,[]);
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-search-input");
  await app.type("id:settings-search-input","伴读标签");
  await app.submit("id:settings-search-input");
  await app.waitFor(option("guide"));
  await app.wait(150);
  await toggle(app,"guide",["guide"]);
  await toggle(app,"cards",["cards","guide"]);
  await toggle(app,"deep",optional);
  await toggle(app,"cards",["deep","guide"]);
  await toggle(app,"guide",["deep"]);
  await toggle(app,"deep",[]);
  await toggle(app,"deep",["deep"]);
  await toggle(app,"guide",["deep","guide"]);
  await toggle(app,"cards",optional);
  await app.keyboard.press("escape");
  if (app.shows("id:settings-search-input")) await app.keyboard.press("escape");
  await app.waitFor(tab("transcript"));
  expectTabs(app,optional);
  await app.press(menu);
  await toggle(app,"deep",["cards","guide"]);
  await toggle(app,"cards",["guide"]);
  await toggle(app,"guide",[]);
  await app.keyboard.press("escape");
  expectTabs(app,[]);
});

test("精读重排保持进度，切换布局保留问答草稿", async () => {
  using app = await player({"media.long":"1", "voice.words":"保留"});
  await app.waitFor(tab("deep"));
  await app.press(tab("deep"));
  const scroller = "id:media-scroll-deep", text = "id:media-text-deep";
  await app.waitFor(text);
  const location = () => (app.layout(scroller)!.y - app.layout(text)!.y + 100) / app.layout(text)!.height;
  await app.scroll(scroller, 2100);
  await app.wait(100);
  const start=location();
  expect(start).toBeGreaterThan(0.1);
  for(const button of [swap,focus,focus]) {
    await app.press(button);
    await app.wait(240);
    expect(Math.abs(location()-start)).toBeLessThan(0.025);
  }
  await app.press(tab("chat"));
  await app.type("text:就这期节目提问，或让 AI 画图解…","草稿");
  await app.press("id:ai-voice-mic");
  await app.waitFor("id:ai-voice-recording");
  await app.press("id:ai-voice-mic");
  await app.waitUntil(() => app.value("id:ai-composer-input") === "草稿保留");
  for(const button of [swap,focus,focus]) {
    await app.press(button);
    expect(app.shows("text:草稿保留")).toBe(true);
  }
  await app.press(tab("deep"));
  await app.wait(240);
  expect(Math.abs(location()-start)).toBeLessThan(0.025);
  await app.scroll(scroller,50000);
  await app.press(focus);
  await app.wait(240);
  const bottom=(selector:string) => app.layout(selector)!.y+app.layout(selector)!.height;
  expect(Math.abs(bottom(text)-bottom(scroller))).toBeLessThan(3);
});

test("上下字幕布局也能只保留问答，进入专注后可直接看字幕", async () => {
  using app = await player({"media.tabs":"[]","media.below":"1","media.left":"1"});
  await app.waitFor(tab("chat"));
  expect(app.accessibility(tab("chat"))?.selected).toBe(true);
  expect(app.shows(tab("transcript"))).toBe(false);
  expect(app.layout(panel)!.x).toBeLessThan(app.layout(stage)!.x);
  await app.press(focus);
  expect(app.accessibility(tab("chat"))?.selected).toBe(true);
  await app.press(tab("transcript"));
  await app.keyboard.press("escape");
  expect(app.accessibility(tab("chat"))?.selected).toBe(true);
});

for(const [locale,guide] of [["zh-CN","导读"],["en-US","Guide"],["ja-JP","ガイド"],["zh-TW","導讀"]]) {
  test("窄窗五项伴读标签与右侧工具完整可见 "+locale, async () => {
    using app=await player({[preference]:JSON.stringify(optional)},locale);
    await app.setViewport(980,680);
    await app.waitFor(menu);
    expect(app.accessibility(tab("guide"))?.label).toBe(guide);
    const header = app.layout("id:media-reading-header")!;
    let right = header.x;
    for (const button of [...allTabs.map(tab),menu,"id:media-typography",swap,focus,"id:media-collapse"]) {
      const box = app.layout(button)!;
      expect(box.clipped).toBe(false);
      expect(box.width).toBeGreaterThan(0);
      expect(box.x).toBeGreaterThanOrEqual(right - 1);
      right = box.x + box.width;
      expect(right).toBeLessThanOrEqual(header.x + header.width + 1);
    }
    await app.press(tab("guide"));
    expect(app.accessibility(tab("guide"))?.selected).toBe(true);
    await app.press("id:media-collapse");
    expect(app.shows(panel)).toBe(false);
  });
}
