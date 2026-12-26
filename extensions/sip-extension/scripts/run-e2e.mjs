/**
 * [INPUT]: CLI 参数（--changed / --only / --evidence / --workers / --unit / --no-build / --all）。
 * [OUTPUT]: 自动定位 Playwright Python、按需增量快构、并行启动 run-e2e.py（可选并行跑单测和 typecheck）。
 * [POS]: 统一入口 `npm run test:e2e` / `test:e2e:changed` / `test:fast`。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { execFileSync, execSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = resolve(__dirname, "..");

function findPlaywrightPython() {
  if (process.env.SIP_MV3_E2E_PYTHON) return process.env.SIP_MV3_E2E_PYTHON;
  try {
    const pwBin = execSync("command -v playwright", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (pwBin) {
      const firstLine = readFileSync(pwBin, "utf8").split("\n")[0];
      if (firstLine.startsWith("#!")) {
        const interp = firstLine.slice(2).trim().split(/\s+/)[0];
        if (interp) return interp;
      }
    }
  } catch {
    // fall through
  }
  return "python3";
}

function runAsync(cmd, args, opts = {}) {
  return new Promise((resolvePromise) => {
    const t0 = performance.now();
    const child = spawn(cmd, args, {
      cwd: EXT_ROOT,
      stdio: opts.stdio || "inherit",
      env: { ...process.env, ...(opts.env || {}) },
    });
    child.on("close", (code) => {
      resolvePromise({ code: code ?? 1, ms: Math.round(performance.now() - t0) });
    });
    child.on("error", (err) => {
      console.error(err);
      resolvePromise({ code: 1, ms: Math.round(performance.now() - t0) });
    });
  });
}

const rawArgs = process.argv.slice(2);
const noBuild = rawArgs.includes("--no-build");
const withUnit = rawArgs.includes("--unit");
const pyArgs = rawArgs.filter((a) => a !== "--no-build" && a !== "--unit");

const tStart = performance.now();
if (!noBuild) {
  execFileSync(
    process.execPath,
    ["--experimental-strip-types", join(__dirname, "build-chrome-fast.mjs"), "--if-stale"],
    { cwd: EXT_ROOT, stdio: "inherit" },
  );
}

const py = findPlaywrightPython();
const tasks = [runAsync(py, [join(__dirname, "run-e2e.py"), ...pyArgs])];
if (withUnit) {
  tasks.push(runAsync("npm", ["test"]));
  tasks.push(runAsync("npm", ["run", "typecheck"]));
}

const results = await Promise.all(tasks);
const failed = results.some((r) => r.code !== 0);
const totalMs = Math.round(performance.now() - tStart);
console.log(`[run-e2e] total wall time: ${(totalMs / 1000).toFixed(2)}s`);
process.exit(failed ? 1 : 0);
