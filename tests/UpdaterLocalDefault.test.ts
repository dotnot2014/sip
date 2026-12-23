/**
 * [INPUT]: depends on expect, test from "nsh/test", Storage from "nsh", and autoDownloadUpdates/hydrateUpdaterPrefs from ../src/store/updater
 * [OUTPUT]: 校验本地修改版默认不自动下载官方更新，旧版留下的 autoDownload=true 不会重新打开它。
 * [POS]: 防止官方 OTA 在退出时静默覆盖本地构建的回归测试
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { autoDownloadUpdates, hydrateUpdaterPrefs } from "../src/store/updater";

test("local build keeps official auto-download off even when old prefs enabled it", async () => {
  expect(autoDownloadUpdates()).toBe(false);
  try {
    await Storage.setItem("sip.updater.prefs.v1", JSON.stringify({ autoDownload: true }));
  } catch {
    // Headless environments without Storage still verify the default above.
  }
  await hydrateUpdaterPrefs();
  expect(autoDownloadUpdates()).toBe(false);
});
