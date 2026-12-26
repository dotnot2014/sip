/**
 * [INPUT]: 相邻的 qiaomu-reader 源码、依赖和 Sip 阅读器入口。Binaryen 将 OpenJPEG 转为标准 SIMD。
 * [OUTPUT]: 构建时阻止 Foliate 在正文就绪前分页。离线阅读页面、脚本（含 book-engine.js.gz）、样式和 Kindle 转换器。校验阅读脚本语法。
 * [POS]: 只在更新阅读引擎时运行。普通构建使用已提交的产物。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { execFileSync } from "node:child_process";
import { Script } from "node:vm";
import { gzipSync } from "node:zlib";
import path from "node:path";
import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createPdfjsPatchPlugin } from "./pdfjs-patch-plugin.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const qiaomuReaderRoot = path.resolve(repoRoot, "..", "qiaomu-reader");
const qiaomuNodeModules = path.join(qiaomuReaderRoot, "node_modules");
const requireFromQiaomu = createRequire(path.join(qiaomuReaderRoot, "package.json"));
const esbuild = requireFromQiaomu("esbuild");

const outDir = path.join(repoRoot, "ext", "sip-native", "assets", "book-engine");
fs.mkdirSync(outDir, { recursive: true });

// ---------- Foliate 1.0.1 ----------
// 章节切换时 ResizeObserver 早于 iframe 的正文到达。load 回调会完成首次排版。
const foliateLayout = {
  name: "sip-foliate-layout",
  setup(build) {
    build.onLoad({ filter: /[\\/]foliate-js[\\/]paginator\.js$/ }, ({ path: source }) => {
      const code = fs.readFileSync(source, "utf8");
      const before = /if \(!this\.#view\) return(?=\s+this\.#view\.render\()/;
      if (!before.test(code)) throw new Error("Foliate 分页器已变更，请复核首次排版时机");
      return { contents: code.replace(before, "if (!this.#view?.document?.body) return"), loader: "js" };
    });
  },
};

// WebKit 支持标准 SIMD，但部分版本无法编译 OpenJPEG 的 relaxed_madd。
// 只转换归档中的 OpenJPEG。保留原有离线加载、缓存和失败回退。
const pdfImageArchive = {
  name: "sip-pdf-image-archive",
  setup(build) {
    build.onLoad({ filter: /[\\/]pdf-wasm-data\.js$/ }, async ({ path: source }) => {
      const { EMBEDDED_PDF_WASM_ARCHIVE } = await import(pathToFileURL(source).href);
      const zip = await requireFromQiaomu("jszip").loadAsync(EMBEDDED_PDF_WASM_ARCHIVE, { base64: true });
      const jpeg = zip.file("openjpeg.wasm");
      const wasmOpt = createRequire(import.meta.url).resolve("binaryen/bin/wasm-opt");
      const bytes = execFileSync(process.execPath, [
        wasmOpt, "-", "--enable-simd", "--enable-relaxed-simd", "--enable-bulk-memory",
        "--enable-nontrapping-float-to-int", "--enable-sign-ext", "--remove-relaxed-simd", "-o", "-",
      ], { input: await jpeg.async("nodebuffer") });
      if (!WebAssembly.validate(bytes)) throw new Error("OpenJPEG 转换后未通过 WebAssembly 校验");
      zip.file(jpeg.name, bytes, { date: jpeg.date });
      const data = await zip.generateAsync({
        type: "base64", compression: "DEFLATE", compressionOptions: { level: 9 }, platform: "UNIX",
      });
      return { contents: `export const EMBEDDED_PDF_WASM_ARCHIVE = ${JSON.stringify(data)};`, loader: "js" };
    });
  },
};

// Build main offline Book Engine bundle (Foliate + PDF.js + CMaps/WASM + Marked + Bridge)
await esbuild.build({
  entryPoints: [path.join(__dirname, "src", "sip-book-engine.js")],
  bundle: true,
  platform: "browser",
  format: "iife",
  target: ["safari16", "chrome118"],
  minify: true,
  outfile: path.join(outDir, "book-engine.js"),
  nodePaths: [path.join(__dirname, "node_modules"), qiaomuNodeModules],
  plugins: [foliateLayout, pdfImageArchive, createPdfjsPatchPlugin()],
  define: {
    "process.env.NODE_ENV": '"production"',
  },
  logLevel: "info",
});

// Build standalone offline Kindle EPUB -> AZW3 converter (from qiaomu-reader)
await esbuild.build({
  entryPoints: [path.join(qiaomuReaderRoot, "src", "kindle-converter-worker.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: ["node20"],
  minify: true,
  alias: {
    setimmediate: path.join(qiaomuReaderRoot, "src", "kindle-zip-scheduler.js"),
    immediate: path.join(qiaomuReaderRoot, "src", "kindle-zip-scheduler.js"),
  },
  outfile: path.join(outDir, "kindle-converter.cjs"),
  nodePaths: [qiaomuNodeModules],
  logLevel: "info",
});

fs.copyFileSync(path.join(__dirname, "src", "index.html"), path.join(outDir, "index.html"));
fs.copyFileSync(path.join(__dirname, "src", "book-engine.css"), path.join(outDir, "book-engine.css"));

// 脚本包含二进制字典。只解析，不在构建进程执行阅读器。
const enginePath = path.join(outDir, "book-engine.js");
const engineBuf = fs.readFileSync(enginePath);
new Script(engineBuf.toString("utf8"), { filename: enginePath });
const engineGzPath = path.join(outDir, "book-engine.js.gz");
fs.writeFileSync(engineGzPath, gzipSync(engineBuf, { level: 9 }));
const stat = fs.statSync(enginePath);
const gzStat = fs.statSync(engineGzPath);
const kStat = fs.statSync(path.join(outDir, "kindle-converter.cjs"));
console.log(
  `Built book-engine.js (${(stat.size / 1024 / 1024).toFixed(2)} MB) + book-engine.js.gz (${(gzStat.size / 1024).toFixed(0)} KB) + kindle-converter.cjs (${(kStat.size / 1024).toFixed(0)} KB)`
);
