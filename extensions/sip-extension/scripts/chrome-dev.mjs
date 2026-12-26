/**
 * [INPUT]: 扩展源码变动、可选 --headless / --cdp-port / --bridge-port / --real-sip / --fresh-profile 参数。
 * [OUTPUT]: 模拟划线保存和改译。常驻隔离 Chromium + 内置 Mock Sip 桥接/夹具服务 + esbuild 毫秒级增量热重载守护进程。
 * [POS]: 真 Chrome MV3 开发联调与 Agent 零冷启验证的常驻底座，会话写入 .dev-cache/dev-session.json。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFastBuilder, EXT_ROOT } from "./build-chrome-fast.mjs";
import {
  evalInTarget,
  extractExtensionId,
  reloadExtension,
  sendCdp,
  waitForServiceWorker,
  waitForVersion,
} from "./cdp-client.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEV_CACHE_DIR = join(EXT_ROOT, ".dev-cache");
const SESSION_FILE = join(DEV_CACHE_DIR, "dev-session.json");
const DEFAULT_PROFILE_DIR = join(DEV_CACHE_DIR, "chrome-profile");

const DEV_TOKEN = "sip-dev-token";

const FIXTURE_ARTICLE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Sip Dev Fixture Article</title>
  <meta name="author" content="Sip Dev Harness" />
  <meta property="og:site_name" content="Sip Workbench" />
  <meta name="description" content="Persistent local fixture page for rapid MV3 extension testing." />
  <style>
    :root { color-scheme: light dark; }
    body {
      margin: 0 auto;
      max-width: 780px;
      padding: 40px 28px 120px;
      font: 17px/1.72 "LXGW WenKai", "Noto Sans SC", system-ui, -apple-system, sans-serif;
      background: #faf8f4;
      color: #24211c;
    }
    @media (prefers-color-scheme: dark) {
      body { background: #181715; color: #ece7df; }
      a { color: #8ab4f8; }
      .meta { color: #aba397; }
    }
    h1 { font-size: 28px; line-height: 1.3; margin: 0 0 8px; letter-spacing: -0.02em; }
    .meta { color: #6e675d; font-size: 13px; margin-bottom: 28px; }
    p { margin: 20px 0; }
    a { color: #194ba0; text-decoration-thickness: 1px; text-underline-offset: 3px; }
    input, textarea {
      width: 100%;
      box-sizing: border-box;
      margin-top: 24px;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid rgba(120, 110, 95, 0.35);
      background: transparent;
      color: inherit;
      font: inherit;
    }
  </style>
</head>
<body>
  <main>
    <article>
      <h1>A Practical Guide to Fast Browser Extension Loops</h1>
      <div class="meta">Sip Dev Fixture · Local Loopback Bridge Ready</div>
      <p id="quote-block">
        The first source introduction discusses early drafts:
        <span id="quote-first">A clear record makes the change easier to follow</span> when revising the early report.
        <br />
        The second source introduction confirms the outcome:
        <span id="quote-second">A clear record makes the change easier to follow</span> when revising the independent result.
      </p>
      <p id="para-one">
        Tight feedback cycles turn browser extension development from a slow build-reload ritual into immediate creative iteration.
        <a id="original-link" href="/fixture/references">Reference table</a>
      </p>
      <p id="para-two">
        When the mock bridge answers locally in under two milliseconds, every popup toggle, comparison swap, and companion question feels instantaneous.
      </p>
      <p id="formula-block">
        Formula:
        <math><semantics><msup><mi>x</mi><mn>2</mn></msup><mo>+</mo><mn>1</mn><annotation encoding="application/x-tex">x^2+1</annotation></semantics></math>
      </p>
      <p id="para-long">
        Modern reading workflows rely on crisp typography, predictable keyboard navigation, and zero unexpected focus jumps. Select any phrase here, press Alt+T to translate, Alt+Q to quote into the companion drawer, or click the floating pill when enabled.
      </p>
    </article>
    <input id="fixture-input" aria-label="Reading note field" placeholder="Try typing English and tapping Space 3x for input translation..." />
  </main>
</body>
</html>`;

const MOCK_TRANSLATIONS = {
  microsoft: (t) => `[微软译] ${t}`,
  google: (t) => `[谷歌译] ${t}`,
  bilibili: (t) => `[B站译] ${t}`,
  ai: (t) => `[AI 精译] ${t}`,
};

function startMockBridge(port = 0) {
  const highlights = new Map();
  let nextHighlightId = 1;
  let nextClipId = 1;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const cors = {
      "Access-Control-Allow-Origin": req.headers.origin || "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Sip-Extension",
      "Cache-Control": "no-store",
    };

    const reply = (status, body, contentType = "application/json; charset=utf-8") => {
      const buf = typeof body === "string" ? Buffer.from(body) : Buffer.from(JSON.stringify(body));
      res.writeHead(status, { ...cors, "Content-Type": contentType, "Content-Length": String(buf.length) });
      res.end(buf);
    };

    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      res.end();
      return;
    }

    if (url.pathname === "/" || url.pathname === "/fixture/article") {
      reply(200, FIXTURE_ARTICLE_HTML, "text/html; charset=utf-8");
      return;
    }
    if (url.pathname === "/fixture/references") {
      reply(200, "<!doctype html><html><meta charset='utf-8'><body><h1>Reference Table</h1><a href='/fixture/article'>Back</a></body></html>", "text/html; charset=utf-8");
      return;
    }

    let raw = "";
    for await (const chunk of req) raw += chunk;
    let body = {};
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = {};
      }
    }

    const origin = `http://127.0.0.1:${server.address().port}`;
    switch (url.pathname) {
      case "/api/ext/handshake":
        return reply(200, {
          ok: true,
          protocol: 4,
          version: "0.5.5-dev",
          capabilities: {
            highlightTranslation: true,
            offlineSync: true,
            localVoice: true,
            aiStream: true,
          },
        });
      case "/api/ext/auto-pair":
        return reply(200, { ok: true, connected: true, token: DEV_TOKEN, bridgeUrl: origin });
      case "/api/ext/translate": {
        const engine = String(body.engine || "microsoft");
        const fn = MOCK_TRANSLATIONS[engine] || ((t) => `[译文] ${t}`);
        const texts = Array.isArray(body.texts) ? body.texts : [];
        return reply(200, { ok: true, engine, translations: texts.map((t) => fn(String(t))) });
      }
      case "/api/ext/lookup": {
        const engine = String(body.engine || "microsoft");
        const fn = MOCK_TRANSLATIONS[engine] || ((t) => `[译文] ${t}`);
        const text = String(body.text || "");
        return reply(200, {
          ok: true,
          mode: "translate",
          engine,
          translation: fn(text),
          word: text.split(/\s+/).length === 1 ? { text, phonetic: "/dev/", meanings: [{ pos: "n.", def: `开发模式释义：${text}` }] } : undefined,
        });
      }
      case "/api/ext/vocab/index":
        return reply(200, { ok: true, words: ["iteration", "typography", "predictable"], items: [] });
      case "/api/ext/highlights/by-url": {
        const sourceUrl = url.searchParams.get("url") || "";
        const items = [...highlights.values()].filter((h) => !sourceUrl || h.sourceUrl === sourceUrl);
        return reply(200, { ok: true, highlights: items });
      }
      case "/api/ext/highlight/add": {
        const id = String(body.externalId || `dev-hl-${nextHighlightId++}`);
        const item = { id, color: "amber", ...body };
        highlights.set(id, item);
        return reply(200, { ok: true, highlight: item });
      }
      case "/api/ext/highlight/update": {
        const existing = highlights.get(String(body.id || ""));
        if (existing) Object.assign(existing, body);
        return reply(200, { ok: true, highlight: existing || body });
      }
      case "/api/ext/highlight/translation": {
        const existing = highlights.get(String(body.id || ""));
        if (existing) existing.quoteZh = body.quoteZh;
        return reply(200, { ok: true, highlight: existing || body });
      }
      case "/api/clip/ingest": {
        const articleId = `dev-clip-${nextClipId++}`;
        return reply(200, { ok: true, articleId });
      }
      case "/api/ext/clip/open":
        return reply(200, { ok: true, articleId: body.articleId || "dev-clip-1" });
      case "/api/ext/ai/catalog":
        return reply(200, {
          ok: true,
          models: [{ id: "dev-mock", label: "Dev Mock (Instant)", provider: "mock" }],
          defaultModel: "dev-mock",
        });
      case "/api/ext/ambient/search":
        return reply(200, { ok: true, connections: [], hits: [] });
      case "/api/ext/ai/ask": {
        const q = String(body.question || "这段话讲了什么？");
        const answer = `开发模式模拟回答：针对「${q}」，核心结论是把编辑-验证闭环压到百毫秒级。`;
        if (body.stream) {
          res.writeHead(200, { ...cors, "Content-Type": "text/event-stream; charset=utf-8" });
          res.write(`data: ${JSON.stringify({ delta: answer })}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        return reply(200, { ok: true, answer });
      }
      case "/api/ext/ai/ask/stream": {
        const started = Date.now();
        const q = String(body.question || "这段话讲了什么？");
        let closed = false;
        req.on("close", () => { closed = true; });
        res.writeHead(200, {
          ...cors,
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-store",
        });
        const emit = (ev, data) => {
          if (closed) return;
          res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
        };
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        emit("meta", { engineLabel: "Dev Mock · Streaming", providerId: "mock", model: "dev-stream", isCli: false });
        const thinks = [
          "先快速定位正文核心论点…\n",
          `对照用户问题「${q}」提取关键证据。\n`,
          "按窄侧栏结构组织标题与列表。",
        ];
        for (const t of thinks) {
          if (closed) break;
          emit("think", { delta: t });
          await sleep(120);
        }
        const chunks = [
          `### 核心结论\n\n围绕「**${q}**」，这篇文章最值得带走的三点如下：\n\n`,
          "- **极速反馈闭环**：将构建压到毫秒级，保留注意力流。\n",
          "- **零闪烁流式渲染**：只更新变动尾块，不破坏已选文本与输入框焦点。\n",
          "- **智能滚动跟随**：上滚立即脱锚，不与读者抢滚动条。\n\n",
          "```ts\nconst speed = Math.max(55, Math.min(720, backlog * 5.5));\n```\n\n",
          "需要我继续拆解某个具体细节吗？",
        ];
        let full = "";
        for (const c of chunks) {
          if (closed) break;
          full += c;
          emit("delta", { delta: c });
          await sleep(90);
        }
        if (!closed) {
          emit("done", { ok: true, answer: full, engineLabel: "Dev Mock · Streaming", isCli: false, durationMs: Date.now() - started });
          res.end();
        }
        return;
      }
      default:
        return reply(404, { ok: false, error: `Unmocked dev endpoint: ${url.pathname}` });
    }
  });

  return new Promise((resolvePromise, reject) => {
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      resolvePromise({
        server,
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function findChromiumBinary() {
  if (process.env.CHROME && existsSync(process.env.CHROME)) return process.env.CHROME;
  const cacheBase = join(homedir(), "Library/Caches/ms-playwright");
  if (existsSync(cacheBase)) {
    const entries = readdirSync(cacheBase)
      .filter((n) => n.startsWith("chromium-"))
      .sort()
      .reverse();
    for (const dir of entries) {
      const candidates = [
        join(cacheBase, dir, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
        join(cacheBase, dir, "chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
        join(cacheBase, dir, "chrome-mac/Chromium.app/Contents/MacOS/Chromium"),
        join(cacheBase, dir, "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium"),
      ];
      for (const c of candidates) {
        if (existsSync(c)) return c;
      }
    }
  }
  const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (existsSync(macChrome)) return macChrome;
  throw new Error("未找到 Chromium 或 Google Chrome，请设置 CHROME 环境变量");
}

function parseArgs(argv) {
  const opts = {
    headless: false,
    cdpPort: 9333,
    bridgePort: 0,
    realSip: false,
    freshProfile: false,
    outDir: join(EXT_ROOT, ".output/chrome-mv3-dev"),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--headless") opts.headless = true;
    else if (a === "--real-sip") opts.realSip = true;
    else if (a === "--fresh-profile") opts.freshProfile = true;
    else if (a === "--cdp-port" && argv[i + 1]) {
      opts.cdpPort = Number(argv[++i]);
    } else if (a === "--bridge-port" && argv[i + 1]) {
      opts.bridgePort = Number(argv[++i]);
    } else if (a === "--out" && argv[i + 1]) {
      opts.outDir = resolve(EXT_ROOT, argv[++i]);
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
mkdirSync(DEV_CACHE_DIR, { recursive: true });
if (opts.freshProfile && existsSync(DEFAULT_PROFILE_DIR)) {
  rmSync(DEFAULT_PROFILE_DIR, { recursive: true, force: true });
}
mkdirSync(DEFAULT_PROFILE_DIR, { recursive: true });

const builder = await createFastBuilder({ outDir: opts.outDir });
const initialBuild = await builder.build({ refreshManifest: true });
console.log(`[chrome-dev] initial fast build: ${initialBuild.elapsedMs}ms → ${initialBuild.outDir}`);

const bridge = await startMockBridge(opts.bridgePort);
const fixtureUrl = `${bridge.url}/fixture/article`;
const targetBridgeUrl = opts.realSip ? "http://127.0.0.1:41937" : bridge.url;
console.log(`[chrome-dev] mock bridge/fixture: ${bridge.url} (settings bridgeUrl=${targetBridgeUrl})`);

const chromeBin = findChromiumBinary();
const chromeArgs = [
  `--user-data-dir=${DEFAULT_PROFILE_DIR}`,
  `--remote-debugging-port=${opts.cdpPort}`,
  "--enable-unsafe-extension-debugging",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-background-networking",
  "--disable-sync",
  "--disable-component-update",
  ...(opts.headless ? ["--headless=new"] : []),
  fixtureUrl,
];

const chromeProc = spawn(chromeBin, chromeArgs, {
  stdio: "ignore",
  detached: false,
});

let sw;
let extensionId;
try {
  const version = await waitForVersion(opts.cdpPort, { timeoutMs: 15000 });
  const loaded = await sendCdp(
    version.webSocketDebuggerUrl,
    "Extensions.loadUnpacked",
    { path: initialBuild.outDir },
    6000,
  );
  extensionId = loaded?.id || "";
  sw = await waitForServiceWorker(opts.cdpPort, { timeoutMs: 15000, extensionId });
  if (!extensionId) extensionId = extractExtensionId(sw.url);

  if (!opts.realSip) {
    const deadline = Date.now() + 8000;
    let configured = false;
    let lastErr;
    while (Date.now() < deadline && !configured) {
      try {
        configured = await evalInTarget(
          sw.webSocketDebuggerUrl,
          `typeof chrome !== "undefined" && chrome.storage?.local
            ? chrome.storage.local.set({
                sip_ext_settings_v1: {
                  bridgeUrl: ${JSON.stringify(targetBridgeUrl)},
                  token: ${JSON.stringify(DEV_TOKEN)},
                  enabled: true,
                  offlineFallbackEnabled: false,
                  vocabHighlightEnabled: false,
                  webHighlightsEnabled: true,
                  showFloatingPill: true,
                  imageTranslateHover: false,
                  selectionActionMode: "instant"
                }
              }).then(() => true)
            : false`,
        );
      } catch (err) {
        lastErr = err;
      }
      if (!configured) {
        await new Promise((r) => setTimeout(r, 80));
        sw = await waitForServiceWorker(opts.cdpPort, { timeoutMs: 3000, extensionId });
      }
    }
    if (!configured) {
      throw lastErr || new Error("Service Worker 未暴露 chrome.storage.local");
    }
  }
} catch (err) {
  await builder.dispose();
  if (chromeProc.exitCode === null) chromeProc.kill("SIGTERM");
  await bridge.close();
  throw err;
}

const session = {
  pid: process.pid,
  chromePid: chromeProc.pid,
  cdpPort: opts.cdpPort,
  bridgeUrl: bridge.url,
  targetBridgeUrl,
  fixtureUrl,
  extensionId,
  outDir: initialBuild.outDir,
  headless: opts.headless,
  startedAt: new Date().toISOString(),
};
writeFileSync(SESSION_FILE, JSON.stringify(session, null, 2) + "\n", "utf8");
console.log(`[chrome-dev] READY · extensionId=${extensionId} · cdp=${opts.cdpPort} · fixture=${fixtureUrl}`);

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("[chrome-dev] shutting down...");
  await builder.dispose();
  if (chromeProc.exitCode === null) {
    chromeProc.kill("SIGTERM");
  }
  await bridge.close();
  if (existsSync(SESSION_FILE)) {
    try {
      unlinkSync(SESSION_FILE);
    } catch {
      // ignore
    }
  }
  process.exit(0);
}

chromeProc.on("exit", () => {
  void shutdown();
});
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

builder.watch(
  async ({ elapsedMs }) => {
    try {
      const reloaded = await reloadExtension(opts.cdpPort, {
        extensionId,
        outDir: initialBuild.outDir,
      });
      console.log(`[chrome-dev] rebuilt ${elapsedMs}ms + reloaded ${reloaded.elapsedMs}ms (total ${elapsedMs + reloaded.elapsedMs}ms)`);
    } catch (err) {
      console.error(`[chrome-dev] rebuilt ${elapsedMs}ms, reload failed:`, err?.message || err);
    }
  },
  (err) => {
    console.error("[chrome-dev] build error:", err?.message || err);
  },
);
