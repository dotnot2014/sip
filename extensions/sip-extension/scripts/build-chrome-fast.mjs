/**
 * [INPUT]: wxt.config.ts、package.json、src/entrypoints/* 与 public/ 静态资源。
 * [OUTPUT]: 包含 Chrome 固定指南。基于 esbuild 的极速 Chrome MV3 增量构建器（导出 createFastBuilder 并支持 CLI / --watch / --if-stale / --check）。
 * [POS]: 日常开发与本地 E2E 回归专用快车道；正式发版与 Safari 构建继续走 WXT。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const EXT_ROOT = resolve(__dirname, "..");

const UI_PAGES = ["popup", "sidepanel", "options", "mic-permission", "welcome"];

const STAMP_FILE = ".fast-build-stamp";

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

function writeIfChanged(filePath, content) {
  ensureDir(dirname(filePath));
  if (existsSync(filePath)) {
    const existing = readFileSync(filePath, "utf8");
    if (existing === content) return false;
  }
  writeFileSync(filePath, content, "utf8");
  return true;
}

function syncFile(src, dst) {
  ensureDir(dirname(dst));
  const srcStat = statSync(src);
  if (existsSync(dst)) {
    const dstStat = statSync(dst);
    if (dstStat.size === srcStat.size && dstStat.mtimeMs >= srcStat.mtimeMs) {
      return false;
    }
  }
  copyFileSync(src, dst);
  return true;
}

function syncDir(srcDir, dstDir) {
  if (!existsSync(srcDir)) return 0;
  let copied = 0;
  ensureDir(dstDir);
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const src = join(srcDir, entry.name);
    const dst = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copied += syncDir(src, dst);
    } else if (entry.isFile()) {
      if (syncFile(src, dst)) copied += 1;
    }
  }
  return copied;
}

function newestMtime(pathOrDir) {
  if (!existsSync(pathOrDir)) return 0;
  const st = statSync(pathOrDir);
  if (!st.isDirectory()) return st.mtimeMs;
  let max = st.mtimeMs;
  for (const entry of readdirSync(pathOrDir, { withFileTypes: true })) {
    const m = newestMtime(join(pathOrDir, entry.name));
    if (m > max) max = m;
  }
  return max;
}

export function isBuildStale(outDir) {
  const manifestPath = join(outDir, "manifest.json");
  const stampPath = join(outDir, STAMP_FILE);
  if (!existsSync(manifestPath) || !existsSync(stampPath)) return true;
  const stampMtime = statSync(stampPath).mtimeMs;
  const inputs = [
    join(EXT_ROOT, "src"),
    join(EXT_ROOT, "public"),
    join(EXT_ROOT, "wxt.config.ts"),
    join(EXT_ROOT, "package.json"),
    join(EXT_ROOT, "scripts/build-chrome-fast.mjs"),
  ];
  return inputs.some((input) => newestMtime(input) > stampMtime);
}

async function loadManifestJson() {
  const wxtUrl = pathToFileURL(join(EXT_ROOT, "wxt.config.ts")).href;
  const mod = await import(`${wxtUrl}?t=${Date.now()}`);
  const cfg = mod.default;
  if (!cfg || typeof cfg.manifest !== "function") {
    throw new Error("wxt.config.ts 缺少 manifest({ browser }) 配置函数");
  }
  const pkg = JSON.parse(readFileSync(join(EXT_ROOT, "package.json"), "utf8"));
  const base = cfg.manifest({ browser: "chrome" });
  const manifest = {
    manifest_version: 3,
    name: base.name,
    description: base.description,
    version: pkg.version,
    short_name: base.short_name,
    icons: base.icons,
    permissions: base.permissions,
    side_panel: base.side_panel,
    host_permissions: base.host_permissions,
    web_accessible_resources: base.web_accessible_resources,
    commands: base.commands,
    action: {
      ...base.action,
      default_popup: "popup.html",
    },
    background: {
      service_worker: "background.js",
    },
    options_ui: {
      open_in_tab: true,
      page: "options.html",
    },
    content_scripts: [
      {
        matches: ["http://*/*", "https://*/*"],
        run_at: "document_idle",
        js: ["content-scripts/content.js"],
      },
      {
        matches: ["*://*.bilibili.com/*", "*://*.netflix.com/*", "*://*.youtube.com/*"],
        run_at: "document_start",
        js: ["content-scripts/yt-bootstrap.js"],
      },
    ],
  };
  return JSON.stringify(manifest);
}

function buildHtmlForPage(page) {
  const srcHtml = readFileSync(join(EXT_ROOT, "src/entrypoints", page, "index.html"), "utf8");
  const titleMatch = srcHtml.match(/<title>([^<]*)<\/title>/);
  const title = titleMatch ? titleMatch[1] : "Sip · 细品";
  const langMatch = srcHtml.match(/<html\s+lang="([^"]+)"/);
  const lang = langMatch ? langMatch[1] : "zh-CN";
  return `<!doctype html>
<html lang="${lang}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${title}</title>
    <link rel="stylesheet" href="./assets/${page}.css" />
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="./${page}.js"></script>
  </body>
</html>
`;
}

function syncStaticAndHtml(outDir) {
  syncDir(join(EXT_ROOT, "public"), outDir);
  for (const page of UI_PAGES) {
    const cssSrc = join(EXT_ROOT, "src/entrypoints", page, "style.css");
    if (existsSync(cssSrc)) {
      syncFile(cssSrc, join(outDir, "assets", `${page}.css`));
    }
    writeIfChanged(join(outDir, `${page}.html`), buildHtmlForPage(page));
  }
}

function runManifestCheck(outDir) {
  execFileSync(
    process.execPath,
    [join(__dirname, "check-manifest.mjs"), "chrome", outDir],
    { cwd: EXT_ROOT, stdio: "inherit" },
  );
}

function makeEsbuildSpecs(outDir) {
  const common = {
    bundle: true,
    minify: false,
    sourcemap: false,
    target: "chrome120",
    logLevel: "silent",
    absWorkingDir: EXT_ROOT,
    define: {
      "process.env.NODE_ENV": '"development"',
    },
  };
  return [
    {
      ...common,
      format: "iife",
      outfile: join(outDir, "background.js"),
      banner: {
        js: "var defineBackground = function (def) { return typeof def === 'function' ? { main: def } : def; };",
      },
      stdin: {
        contents: `
import bg from "./src/entrypoints/background.ts";
if (typeof bg === "function") bg();
else bg?.main?.();
`,
        resolveDir: EXT_ROOT,
        loader: "ts",
        sourcefile: "virtual-background.ts",
      },
    },
    {
      ...common,
      format: "iife",
      outfile: join(outDir, "content-scripts/content.js"),
      banner: {
        js: "var defineContentScript = function (def) { return def; };",
      },
      stdin: {
        contents: `
import cs from "./src/entrypoints/content.ts";
cs?.main?.();
`,
        resolveDir: EXT_ROOT,
        loader: "ts",
        sourcefile: "virtual-content.ts",
      },
    },
    {
      ...common,
      format: "iife",
      outfile: join(outDir, "content-scripts/yt-bootstrap.js"),
      banner: {
        js: "var defineContentScript = function (def) { return def; };",
      },
      stdin: {
        contents: `
import cs from "./src/entrypoints/yt-bootstrap.content.ts";
cs?.main?.();
`,
        resolveDir: EXT_ROOT,
        loader: "ts",
        sourcefile: "virtual-yt-bootstrap.ts",
      },
    },
    ...UI_PAGES.map((page) => ({
      ...common,
      format: "esm",
      entryPoints: [join(EXT_ROOT, "src/entrypoints", page, "main.ts")],
      outfile: join(outDir, `${page}.js`),
    })),
  ];
}

export async function createFastBuilder({ outDir = join(EXT_ROOT, ".output/chrome-mv3"), check = false } = {}) {
  const absOut = resolve(EXT_ROOT, outDir);
  ensureDir(absOut);
  ensureDir(join(absOut, "content-scripts"));
  ensureDir(join(absOut, "assets"));

  const specs = makeEsbuildSpecs(absOut);
  let contexts = null;
  let watchers = [];
  let cachedManifest = null;
  let building = null;

  async function ensureContexts() {
    if (!contexts) {
      contexts = await Promise.all(specs.map((spec) => esbuild.context(spec)));
    }
    return contexts;
  }

  async function build({ refreshManifest = false } = {}) {
    if (building) return building;
    building = (async () => {
      const t0 = performance.now();
      if (!cachedManifest || refreshManifest) {
        cachedManifest = await loadManifestJson();
      }
      writeIfChanged(join(absOut, "manifest.json"), cachedManifest);
      syncStaticAndHtml(absOut);
      const ctxs = await ensureContexts();
      await Promise.all(ctxs.map((ctx) => ctx.rebuild()));
      const elapsedMs = Math.round(performance.now() - t0);
      writeFileSync(
        join(absOut, STAMP_FILE),
        JSON.stringify({ builtAt: new Date().toISOString(), elapsedMs, outDir: absOut }) + "\n",
        "utf8",
      );
      if (check) runManifestCheck(absOut);
      return { outDir: absOut, elapsedMs };
    })();
    try {
      return await building;
    } finally {
      building = null;
    }
  }

  function startWatch(onRebuilt, onError) {
    let timer = null;
    let pendingManifest = false;
    const schedule = (filename) => {
      if (filename && (filename.endsWith("wxt.config.ts") || filename.endsWith("package.json"))) {
        pendingManifest = true;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        const refreshManifest = pendingManifest;
        pendingManifest = false;
        try {
          const result = await build({ refreshManifest });
          onRebuilt?.(result);
        } catch (err) {
          onError?.(err);
        }
      }, 50);
    };

    const watchTargets = [
      { path: join(EXT_ROOT, "src"), recursive: true },
      { path: join(EXT_ROOT, "public"), recursive: true },
      { path: join(EXT_ROOT, "wxt.config.ts"), recursive: false },
      { path: join(EXT_ROOT, "package.json"), recursive: false },
    ];
    for (const target of watchTargets) {
      if (!existsSync(target.path)) continue;
      const watcher = watch(target.path, { recursive: target.recursive }, (_event, filename) => {
        schedule(filename ? String(filename) : "");
      });
      watchers.push(watcher);
    }
  }

  async function dispose() {
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    watchers = [];
    if (contexts) {
      await Promise.all(contexts.map((ctx) => ctx.dispose()));
      contexts = null;
    }
  }

  return { outDir: absOut, build, watch: startWatch, dispose };
}

function parseArgs(argv) {
  const opts = {
    outDir: join(EXT_ROOT, ".output/chrome-mv3"),
    check: false,
    watch: false,
    ifStale: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out" && argv[i + 1]) {
      opts.outDir = resolve(EXT_ROOT, argv[i + 1]);
      i += 1;
    } else if (arg === "--check") {
      opts.check = true;
    } else if (arg === "--watch") {
      opts.watch = true;
    } else if (arg === "--if-stale") {
      opts.ifStale = true;
    }
  }
  return opts;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.ifStale && !opts.watch && !isBuildStale(opts.outDir)) {
    console.log(`[fast-build] up to date (${opts.outDir})`);
    process.exit(0);
  }
  const builder = await createFastBuilder({ outDir: opts.outDir, check: opts.check });
  const initial = await builder.build({ refreshManifest: true });
  console.log(`[fast-build] Chrome MV3 ready in ${initial.elapsedMs}ms → ${initial.outDir}`);
  if (opts.watch) {
    console.log("[fast-build] watching src/, public/, wxt.config.ts, package.json ...");
    builder.watch(
      ({ elapsedMs }) => console.log(`[fast-build] rebuilt in ${elapsedMs}ms`),
      (err) => console.error("[fast-build] build error:", err?.message || err),
    );
    const shutdown = async () => {
      await builder.dispose();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  } else {
    await builder.dispose();
  }
}
