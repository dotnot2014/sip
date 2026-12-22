/**
 * [INPUT]: 合成 SettingsSocialPanel 与登录态 RPC。
 * [OUTPUT]: 验证检测文案、频控期禁发、到期恢复及其他服务配置保留。
 * [POS]: 公众号设置的离线交互回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

test("公众号检测区分登录过期与频控，冷却时停发并在到期后恢复", async () => {
  using app = await open("./SocialWechatTab.tsx", { platform: "macos", locale: "zh-CN" });
  await app.waitFor("text:已配置（DJL••••0001）");
  expect(app.value("id:wechat-bridge-url-input")).toBe("http://127.0.0.1:8001");

  await app.press("id:wechat-mp-test-btn");
  await app.waitFor("text:CHECKS:1");
  await app.waitFor("id:wechat-mp-test-result");
  await app.waitFor("text:✓ 登录态有效。检测仅确认后台会话，不保证订阅成功。 · 85ms");

  await app.press("id:fixture-expired");
  await app.press("id:wechat-mp-test-btn");
  await app.waitFor("text:✗ 微信公众平台登录已过期，请重新扫码 · 85ms");
  expect(app.shows("id:wechat-circuit-banner")).toBe(false);

  await app.press("id:fixture-limited");
  await app.press("id:wechat-mp-test-btn");
  await app.waitFor("id:wechat-circuit-banner");
  await app.waitFor("text:直连已暂停，无需重新登录。");
  expect(app.shows("text:重置冷却")).toBe(false);
  const blocked = await app.press("id:wechat-mp-test-btn").then(
    () => "",
    (error: unknown) => String(error),
  );
  expect(blocked).toContain("is disabled");
  expect(app.shows("text:CHECKS:3")).toBe(true);
  await app.waitFor("text:微信公众平台频控，1 秒后可重试", { timeout: 5000 });

  // 倒计时结束前，不触发直连。结束后仍须由用户点击。
  await app.waitFor("text:已保存登录态", { timeout: 5000 });
  expect(app.shows("id:wechat-circuit-banner")).toBe(false);
  expect(app.shows("text:CHECKS:3")).toBe(true);
  await app.press("id:wechat-mp-test-btn");
  await app.waitFor("text:CHECKS:4");
  expect(app.value("id:wechat-bridge-url-input")).toBe("http://127.0.0.1:8001");
});

test("设置面板打开时能同步后台频控且不会自动检测登录", async () => {
  using app = await open("./SocialWechatTab.tsx", { platform: "macos", locale: "zh-CN" });
  await app.waitFor("text:已保存登录态");
  await app.press("id:fixture-background");
  await app.waitFor("id:wechat-circuit-banner");
  expect(app.shows("text:CHECKS:0")).toBe(true);
});
