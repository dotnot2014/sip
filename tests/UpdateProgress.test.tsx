/**
 * [INPUT]: UpdateProgress.tsx 的真实设置页和模拟传输。
 * [OUTPUT]: 核对下载按钮位置、准备安装期间的操作和就绪状态。
 * [POS]: 与 Updater.test.ts 分别验证界面几何和下载策略。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

for (const width of [490, 680, 900]) {
  test(`更新进度与速度变化时按钮不跳动，准备安装后隐藏取消 · ${width}`, async () => {
    using app = await open("./UpdateProgress.tsx", { platform: "macos", locale: "zh-CN", width, height: 850 });
    const id = "id:about-apply-update-btn";
    await app.waitFor(id);
    const start = app.layout(id)!;
    // 跨过普通按钮的转圈延迟，捕获下载标签替换造成的位移。
    await app.wait(300);
    for (let pct = 9; pct <= 97; pct += 8) {
      await app.press("id:step");
      await app.waitFor(`下一步 ${pct}`);
      const box = app.layout(id)!;
      expect(box.y).toBe(start.y);
      expect(box.x).toBe(start.x);
    }
    await app.waitFor("取消下载");
    await app.press("id:step");
    await app.waitFor("准备安装");
    expect(app.layout("取消下载")).toBe(null);
    await app.press("id:step");
    await app.waitFor("立即重启生效");
  });
}
