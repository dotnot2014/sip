/**
 * [INPUT]: .dev-cache/dev-session.json（或 --cdp-port）与控制子命令。
 * [OUTPUT]: 对常驻开发 Chromium 执行 status / reload / open / eval / screenshot / stop。
 * [POS]: 供开发者与 AI Agent 零冷启直连真 Chrome MV3 扩展进行秒级验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  evalInTarget,
  extractExtensionId,
  findServiceWorker,
  getVersion,
  listTargets,
  openTab,
  reloadExtension,
  sendCdp,
} from "./cdp-client.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = resolve(__dirname, "..");
const SESSION_FILE = join(EXT_ROOT, ".dev-cache/dev-session.json");

function readSession() {
  if (!existsSync(SESSION_FILE)) return null;
  try {
    return JSON.parse(readFileSync(SESSION_FILE, "utf8"));
  } catch {
    return null;
  }
}

function parseFlags(argv) {
  const flags = { cdpPort: null, build: false, sw: false, match: "" };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--cdp-port" && argv[i + 1]) flags.cdpPort = Number(argv[++i]);
    else if (a === "--build") flags.build = true;
    else if (a === "--sw") flags.sw = true;
    else if (a === "--match" && argv[i + 1]) flags.match = argv[++i];
    else positional.push(a);
  }
  return { flags, positional };
}

function resolvePort(flags, session) {
  const port = flags.cdpPort || session?.cdpPort;
  if (!port) {
    throw new Error("未检测到运行中的 dev session，请先运行 `npm run dev:chrome` 或传 --cdp-port");
  }
  return port;
}

async function pickTarget(cdpPort, { sw = false, match = "", extensionId = "" } = {}) {
  if (sw) {
    const worker = await findServiceWorker(cdpPort, extensionId);
    if (!worker) throw new Error("未找到运行中的扩展 Service Worker");
    return worker;
  }
  const targets = await listTargets(cdpPort);
  const pages = targets.filter((t) => t.type === "page");
  if (match) {
    const hit = pages.find((p) => p.url.includes(match) || p.title.includes(match));
    if (!hit) throw new Error(`未找到匹配 "${match}" 的页面`);
    return hit;
  }
  const preferred = pages.find((p) => p.url.startsWith("http://127.0.0.1:")) || pages[0];
  if (!preferred) throw new Error("未找到可用页面");
  return preferred;
}

const { flags, positional } = parseFlags(process.argv.slice(2));
const cmd = positional[0] || "status";
const session = readSession();

switch (cmd) {
  case "status": {
    const port = resolvePort(flags, session);
    const version = await getVersion(port);
    const targets = await listTargets(port);
    const sw = targets.find((t) => t.type === "service_worker" && t.url.startsWith("chrome-extension://"));
    const pages = targets.filter((t) => t.type === "page").map((t) => ({ id: t.id, title: t.title, url: t.url }));
    console.log(
      JSON.stringify(
        {
          ok: true,
          browser: version.Browser,
          cdpPort: port,
          extensionId: sw ? extractExtensionId(sw.url) : session?.extensionId || "",
          swActive: Boolean(sw),
          bridgeUrl: session?.bridgeUrl || null,
          fixtureUrl: session?.fixtureUrl || null,
          pages,
        },
        null,
        2,
      ),
    );
    break;
  }

  case "reload": {
    const port = resolvePort(flags, session);
    const outDir = session?.outDir || join(EXT_ROOT, ".output/chrome-mv3-dev");
    if (flags.build) {
      execFileSync(
        process.execPath,
        ["--experimental-strip-types", join(__dirname, "build-chrome-fast.mjs"), "--out", outDir],
        { cwd: EXT_ROOT, stdio: "inherit" },
      );
    }
    const res = await reloadExtension(port, {
      extensionId: session?.extensionId || "",
      outDir,
    });
    console.log(JSON.stringify({ ok: true, ...res }));
    break;
  }

  case "open": {
    const port = resolvePort(flags, session);
    const target = positional[1] || "article";
    const sw = await findServiceWorker(port, session?.extensionId || "");
    const extId = sw ? extractExtensionId(sw.url) : session?.extensionId || "";
    let url = target;
    if (target === "article") url = session?.fixtureUrl || `http://127.0.0.1:${session?.bridgePort || 41937}/fixture/article`;
    else if (target === "popup") url = `chrome-extension://${extId}/popup.html`;
    else if (target === "sidepanel") url = `chrome-extension://${extId}/sidepanel.html`;
    else if (target === "options") url = `chrome-extension://${extId}/options.html`;
    const tab = await openTab(port, url);
    console.log(JSON.stringify({ ok: true, id: tab.id, url: tab.url }));
    break;
  }

  case "eval": {
    const port = resolvePort(flags, session);
    const expression = positional.slice(1).join(" ");
    if (!expression) throw new Error("用法: chrome-ctl eval [--sw] [--match <url>] <expression>");
    const target = await pickTarget(port, {
      sw: flags.sw,
      match: flags.match,
      extensionId: session?.extensionId || "",
    });
    const value = await evalInTarget(target.webSocketDebuggerUrl, expression);
    console.log(JSON.stringify({ ok: true, url: target.url, value }, null, 2));
    break;
  }

  case "screenshot": {
    const port = resolvePort(flags, session);
    const outPath = resolve(EXT_ROOT, positional[1] || ".dev-cache/snap.png");
    const target = await pickTarget(port, {
      sw: false,
      match: flags.match,
      extensionId: session?.extensionId || "",
    });
    const res = await sendCdp(target.webSocketDebuggerUrl, "Page.captureScreenshot", { format: "png" }, 8000);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, Buffer.from(res.data, "base64"));
    console.log(JSON.stringify({ ok: true, path: outPath, url: target.url }));
    break;
  }

  case "stop": {
    if (!session) {
      console.log(JSON.stringify({ ok: true, stopped: false, reason: "no active session" }));
      break;
    }
    for (const pid of [session.pid, session.chromePid]) {
      if (!pid) continue;
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // already exited
      }
    }
    if (existsSync(SESSION_FILE)) {
      try {
        unlinkSync(SESSION_FILE);
      } catch {
        // ignore
      }
    }
    console.log(JSON.stringify({ ok: true, stopped: true, pid: session.pid, chromePid: session.chromePid }));
    break;
  }

  default:
    throw new Error(`未知命令: ${cmd}（支持 status / reload / open / eval / screenshot / stop）`);
}
