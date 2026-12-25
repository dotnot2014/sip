/**
 * [INPUT]: 真实剪藏列表和可切换列宽的测试窗口。
 * [OUTPUT]: 校验按钮在中栏内并响应点击。比较窄栏和宽栏的中文标题宽度。
 * [POS]: Windows 原生构建保留暗色和四语放大截图。无界面测试覆盖同组操作。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

type App = Awaited<ReturnType<typeof open>>;
async function saveColumn(app: App, suffix = "") {
  try {
    await app.screenshot(".nsh/clips-narrow" + suffix + ".png");
  } catch (error) {
    if (!String(error).includes("a screenshot needs a real platform")) throw error;
  }
}

function checkColumn(app: App, width: number) {
  const column = app.layout("id:stream-column")!;
  expect(column.width).toBe(width);
  const inside = (id: string) => {
    const box = app.layout("id:" + id)!;
    expect(box).toBeTruthy();
    expect(box.hidden || box.clipped).toBe(false);
    expect(box.width).toBeGreaterThan(0);
    expect(box.x).toBeGreaterThanOrEqual(column.x);
    expect(box.x + box.width).toBeLessThanOrEqual(column.x + width + 0.5);
    expect(box.y + box.height).toBeLessThanOrEqual(column.y + column.height);
    return box;
  };
  const actions = ["clips-empty-paste-link", "clips-empty-local-media", "clips-empty-add-folder"].map(inside);
  for (const [i, box] of actions.entries()) {
    expect(box.width).toBeGreaterThanOrEqual(160);
    expect(box.width).toBe(actions[0].width);
    if (i) expect(box.y).toBeGreaterThanOrEqual(actions[i - 1].y + actions[i - 1].height);
  }
  const controls = ["stream-header-title", "media-collection-import-btn", "stream-filter-btn",
    "stream-search-toggle", "stream-refresh", "stream-options"].map(inside);
  for (let i = 1; i < controls.length; i++) {
    expect(controls[i].x).toBeGreaterThanOrEqual(controls[i - 1].x + controls[i - 1].width - 0.5);
  }
  return controls[0].width;
}

test("Windows clips 250 · 窄栏三项导入可用，拖宽后再缩回不裁切", async () => {
  using app = await open("./ClipsNarrow.tsx", {
    platform: "windows", locale: "zh-CN", colorScheme: "dark", width: 820, height: 640,
  });
  await app.waitFor("id:clips-empty-paste-link");
  expect(app.texts()).toContain("剪藏与导入");
  const titleWidth = checkColumn(app, 250);
  expect(app.layout("id:clips-import-label")).toBeNull();
  await saveColumn(app);
  await app.press("id:resize");
  await app.waitFor("id:clips-import-label");
  expect(checkColumn(app, 400)).toBe(titleWidth);
  await app.press("id:resize");
  checkColumn(app, 250);
  await app.press("id:clips-empty-local-media");
  await app.waitFor("id:picker-opened");
  await app.press("id:clips-empty-add-folder");
  await app.waitFor("id:folder-dialog");
  await app.press("id:folder-cancel");
  await app.press("id:clips-empty-paste-link");
  await app.waitFor("id:media-link-import-dialog");
}, 30000);

for (const locale of ["zh-CN", "zh-TW", "en", "ja"]) {
  test("剪藏窄栏放大到 115% 并从顶栏导入 · " + locale, async () => {
    using app = await open("./ClipsNarrow.tsx", {
      platform: locale === "zh-CN" ? "macos" : "windows", locale, fontScale: 1.15, width: 820, height: 640,
    });
    await app.waitFor("id:clips-empty-local-media");
    checkColumn(app, 250);
    await saveColumn(app, "-115-" + locale);
    await app.press("id:media-collection-import-btn");
    await app.waitFor("id:clips-import-menu");
    await app.press("id:clips-import-local-media-btn");
    await app.waitFor("id:picker-opened");
  });
}
