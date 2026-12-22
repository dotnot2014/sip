/**
 * [INPUT]: SocialLogin 内存回执与登录窗。
 * [OUTPUT]: 验证手动输入防误存、取消、切换和清理失败。
 * [POS]: 以本地原生模拟事件控制回执发生顺序。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { open, expect, test } from "nsh/test";

const launch = (storage: Record<string, string>) =>
  open("./SocialLogin.tsx", { platform: "macos", locale: "zh-CN", storage, width: 960, height: 720 });
type LoginTest = Awaited<ReturnType<typeof launch>>;
const select = (app: LoginTest, platform: "reddit" | "x") => app.nativeEvent("id:login-events", "select", { platform });
const release = (app: LoginTest, name: string) => app.nativeEvent("id:login-events", "release", { name });

test("社交登录取消后，迟到的清理回执不会打开窗口", async () => {
  using app = await launch({ "hold.清理 reddit": "1" });
  await select(app, "reddit");
  await app.waitFor("text:清理 reddit");
  await app.press("text:取消");
  await release(app, "清理 reddit");
  expect(app.shows("id:social-login-dialog")).toBe(false);
  await select(app, "x");
  await app.waitFor("text:清理 reddit|清理 x|打开 x 1");
});

test("原生窗口打开回执迟到时，只关闭被替换的会话", async () => {
  using app = await launch({ "hold.打开 reddit": "1" });
  await select(app, "reddit");
  await app.waitFor("text:清理 reddit|打开 reddit 1");
  await select(app, "x");
  await release(app, "打开 reddit");
  await app.waitFor("text:清理 reddit|打开 reddit 1|关闭 1|清理 x|打开 x 2");
  expect(app.shows("id:social-login-dialog")).toBe(true);
});

test("旧账号读取成功的回执不能关闭新账号窗口或更新状态", async () => {
  using app = await launch({ "hold.读取 reddit": "1" });
  await select(app, "reddit");
  await app.waitFor("text:清理 reddit|打开 reddit 1");
  await app.press("id:social-login-capture-btn");
  await app.waitFor("text:清理 reddit|打开 reddit 1|读取 reddit 1");
  await select(app, "x");
  await app.waitFor("text:清理 reddit|打开 reddit 1|读取 reddit 1|关闭 1|清理 x|打开 x 2");
  await release(app, "读取 reddit");
  expect(app.shows("id:social-login-dialog")).toBe(true);
  await app.press("id:social-login-capture-btn");
  await app.waitFor("text:清理 reddit|打开 reddit 1|读取 reddit 1|关闭 1|清理 x|打开 x 2|读取 x 2|成功 x|关闭 2");
});

test("清理失败保留登录弹窗且不发出窗口打开或读取请求", async () => {
  using app = await launch({ "清理失败": "reddit" });
  await select(app, "reddit");
  await app.waitFor("text:清理 reddit");
  await app.waitFor("id:social-login-switch-manual-btn");
  expect(app.shows("id:social-login-dialog")).toBe(true);
  await app.press("id:social-login-capture-btn");
  expect(app.shows("text:清理 reddit")).toBe(true);
});

test("手动保存前拒绝浏览器导出文件，失败时不显示原始异常", async () => {
  using app = await launch({});
  await select(app, "reddit");
  await app.waitFor("id:social-login-native-manual-btn");
  await app.press("id:social-login-native-manual-btn");
  await app.waitFor("id:social-login-manual-cookie");
  await app.type("id:social-login-manual-cookie", "# Netscape HTTP Cookie File");
  await app.press("id:social-login-manual-save");
  expect(app.texts().some(text => text.includes("cookies.txt"))).toBe(true);
  expect(app.texts().some(text => text.includes("请求保存"))).toBe(false);
  await select(app, "x");
  await app.waitFor("id:social-login-native-manual-btn");
  await app.press("id:social-login-native-manual-btn");
  await app.waitFor("id:social-login-manual-cookie");
  await app.type("id:social-login-manual-cookie", "example=value");
  await app.press("id:social-login-manual-save");
  await app.waitFor("text:无法保存登录信息，请检查格式后重试。");
  expect(app.texts().some(text => text.includes("synthetic-sensitive-detail"))).toBe(false);
});
