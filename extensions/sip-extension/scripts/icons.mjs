/**
 * [INPUT]: src/lib/sipMark.ts 提供橙底歪头猫。导出时使用 librsvg 的 rsvg-convert。
 * [OUTPUT]: 为浏览器生成各倍率 PNG。同步 Safari 引导图标。构建直接读取已入库图标。
 * [POS]: 运行时不依赖导出工具。桌面端保留原图标和系统遮罩。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { sipMark } from "../src/lib/sipMark.ts";

for (const size of [16, 20, 24, 28, 32, 40, 48, 64, 128]) {
  const png = execFileSync("rsvg-convert", [], { input: sipMark(size) });
  writeFileSync(new URL(`../public/icon/${size}.png`, import.meta.url), png);
  if (size === 128) {
    writeFileSync(new URL("../safari-app/Sip Extension/Sip Extension/Resources/Icon.png", import.meta.url), png);
  }
}
