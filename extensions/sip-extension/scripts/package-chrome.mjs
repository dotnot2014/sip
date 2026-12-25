/**
 * [INPUT]: 校验后的 Chrome MV3 目录和锁定的 JSZip。
 * [OUTPUT]: 输出文件顺序和时间戳固定的版本 ZIP。
 * [POS]: 只打包浏览器运行文件。归档根目录直接包含 manifest.json。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import JSZip from "jszip";

const root = ".output/chrome-mv3";
const { name, version } = JSON.parse(readFileSync("package.json", "utf8"));
const zip = new JSZip();
const date = new Date("1980-01-01T00:00:00Z");
const files = readdirSync(root, { withFileTypes: true, recursive: true })
  .filter((file) => file.isFile() && !file.name.startsWith("."))
  .map((file) => relative(root, join(file.parentPath, file.name)).split(sep).join("/"))
  .sort();
for (const file of files) {
  zip.file(file, readFileSync(join(root, file)), { date, createFolders: false });
}
const dest = `.output/${name}-${version}-chrome.zip`;
writeFileSync(dest, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
console.log(dest);
