/**
 * [INPUT]: package.json 版本与 WXT 生成的 manifest.json。
 * [OUTPUT]: 仅 Chrome 包含固定指南。校验 Safari 脚本编码、浏览器版本、命令、图标像素、设置与伴读入口。发现缺件时终止构建。
 * [POS]: 网页扩展和 Safari 原生封装共用的产物检查。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const [browser, bundleDir] = process.argv.slice(2);
assert.ok(browser === "chrome" || browser === "safari");
const mv = browser === "chrome" ? 3 : 2;
const root = bundleDir ?? `.output/${browser}-mv${mv}`;
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
assert.equal(manifest.version, pkg.version);
assert.equal(manifest.manifest_version, mv);
assert.ok(Object.values(manifest.commands).filter((cmd) => cmd.suggested_key).length <= 4,
  "默认快捷键最多四个");
assert.ok(manifest.commands["open-spotlight"], "缺少知识库检索命令");

// -- Safari MV2 取安装图标。Chrome 工具栏有独立的倍率映射。 --
for (const size of [16, 20, 24, 28, 32, 40, 48, 64, 128]) {
  const file = manifest.icons[size];
  assert.equal(file, `icon/${size}.png`, `缺少 ${size}px 图标`);
  if (browser === "chrome" && size <= 48) {
    assert.equal(manifest.action.default_icon[size], file, `工具栏缺少 ${size}px 图标`);
  }
  const bytes = readFileSync(join(root, file));
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", file);
  assert.equal(bytes.readUInt32BE(16), size, `${file} 宽度不符`);
  assert.equal(bytes.readUInt32BE(20), size, `${file} 高度不符`);
}

assert.equal(manifest.options_ui?.page, "options.html", "缺少扩展设置页");
const files = [
  manifest.options_ui.page,
  ...Object.values(manifest.icons),
  ...manifest.content_scripts.flatMap((entry) => entry.js),
];
if (browser === "chrome") {
  files.push(
    manifest.action.default_popup,
    manifest.background.service_worker,
    manifest.side_panel.default_path,
    "mic-permission.html",
  );
  files.push("welcome.html");
  files.push(...manifest.web_accessible_resources.flatMap((entry) => entry.resources));
} else {
  assert.ok(!existsSync(join(root, "welcome.html")), "Safari 不应包含 Chrome 固定指南");
  assert.ok(!manifest.side_panel && !manifest.permissions.includes("sidePanel"));
  const scripts = [...manifest.background.scripts, ...manifest.content_scripts.flatMap(entry => entry.js ?? [])];
  for (const file of scripts) {
    assert.equal(readFileSync(join(root, file)).subarray(0, 3).toString("hex"), "efbbbf", file + " 缺少 UTF-8 BOM");
  }
  files.push("sidepanel.html", manifest.browser_action.default_popup, ...manifest.background.scripts, ...manifest.web_accessible_resources);
}
assert.ok(files.includes("yt-hook.js"));
for (const file of new Set(files)) {
  assert.ok(statSync(join(root, file)).isFile(), file);
}
console.log(`${browser} MV${mv} · ${pkg.version} · 已核对 ${new Set(files).size} 个入口文件`);
