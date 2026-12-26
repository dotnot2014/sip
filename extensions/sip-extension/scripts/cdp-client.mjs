/**
 * [INPUT]: 本地 Chromium CDP 调试端口（127.0.0.1:<port>）。
 * [OUTPUT]: 零依赖 CDP WebSocket 客户端（列表探测、Service Worker 定位、求值、扩展热重载与截图）。
 * [POS]: chrome-dev.mjs 与 chrome-ctl.mjs 共用的轻量 CDP 协议封装，基于 Node 24 原生 WebSocket。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { setTimeout as delay } from "node:timers/promises";

export async function getVersion(cdpPort) {
  const res = await fetch(`http://127.0.0.1:${cdpPort}/json/version`, {
    signal: AbortSignal.timeout(2500),
  });
  if (!res.ok) throw new Error(`CDP /json/version returned ${res.status}`);
  return res.json();
}

export async function listTargets(cdpPort) {
  const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`, {
    signal: AbortSignal.timeout(2500),
  });
  if (!res.ok) throw new Error(`CDP /json/list returned ${res.status}`);
  return res.json();
}

export async function findServiceWorker(cdpPort, extensionId = "") {
  const targets = await listTargets(cdpPort);
  return (
    targets.find(
      (t) =>
        t.type === "service_worker" &&
        t.url.startsWith("chrome-extension://") &&
        (!extensionId || t.url.startsWith(`chrome-extension://${extensionId}/`)),
    ) ?? null
  );
}

export async function waitForServiceWorker(cdpPort, { timeoutMs = 10000, excludeWsUrl = "", extensionId = "" } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const sw = await findServiceWorker(cdpPort, extensionId);
      if (sw && sw.webSocketDebuggerUrl && sw.webSocketDebuggerUrl !== excludeWsUrl) {
        return sw;
      }
    } catch {
      // Chromium may still be starting
    }
    await delay(40);
  }
  throw new Error(`等待扩展 Service Worker 就绪超时 (${timeoutMs}ms)`);
}

export function extractExtensionId(targetUrl) {
  const match = String(targetUrl || "").match(/^chrome-extension:\/\/([^/]+)/);
  return match ? match[1] : "";
}

export async function sendCdp(wsUrl, method, params = {}, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(new Error(`CDP ${method} timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // ignore
      }
      fn(value);
    };

    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ id: 1, method, params }));
    });
    ws.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.id !== 1) return;
        if (msg.error) {
          finish(reject, new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          finish(resolve, msg.result);
        }
      } catch (err) {
        finish(reject, err);
      }
    });
    ws.addEventListener("error", (event) => {
      finish(reject, new Error(`CDP WebSocket error: ${event?.message || "connection failed"}`));
    });
  });
}

export async function evalInTarget(wsUrl, expression, { timeoutMs = 8000 } = {}) {
  const res = await sendCdp(
    wsUrl,
    "Runtime.evaluate",
    {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    },
    timeoutMs,
  );
  if (res?.exceptionDetails) {
    const detail = res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Evaluation failed";
    throw new Error(detail);
  }
  return res?.result?.value;
}

export async function openTab(cdpPort, url) {
  const res = await fetch(`http://127.0.0.1:${cdpPort}/json/new?${encodeURIComponent(url)}`, {
    method: "PUT",
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`CDP /json/new returned ${res.status}`);
  return res.json();
}

export async function waitForVersion(cdpPort, { timeoutMs = 15000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      return await getVersion(cdpPort);
    } catch {
      // Chromium may still be starting
    }
    await delay(50);
  }
  throw new Error(`等待 Chromium CDP 就绪超时 (${timeoutMs}ms)`);
}

export async function reloadExtension(
  cdpPort,
  { extensionId = "", outDir = "", reloadFixtureTabs = true } = {},
) {
  const t0 = Date.now();
  const prevSw = await findServiceWorker(cdpPort, extensionId);
  const prevId = prevSw ? extractExtensionId(prevSw.url) : extensionId;
  let nextSw = null;
  let nextId = prevId;

  if (outDir) {
    let savedStorage = null;
    if (prevSw?.webSocketDebuggerUrl) {
      try {
        savedStorage = await evalInTarget(
          prevSw.webSocketDebuggerUrl,
          "chrome.storage?.local ? chrome.storage.local.get(null) : null",
          { timeoutMs: 2000 },
        );
      } catch {
        savedStorage = null;
      }
    }

    const version = await getVersion(cdpPort);
    if (prevId) {
      try {
        await sendCdp(version.webSocketDebuggerUrl, "Extensions.uninstall", { id: prevId }, 4000);
      } catch {
        // Ignore if not currently installed
      }
    }
    const loaded = await sendCdp(
      version.webSocketDebuggerUrl,
      "Extensions.loadUnpacked",
      { path: outDir },
      6000,
    );
    nextId = loaded?.id || prevId;
    nextSw = await waitForServiceWorker(cdpPort, {
      timeoutMs: 10000,
      extensionId: nextId,
    });

    if (savedStorage && typeof savedStorage === "object" && Object.keys(savedStorage).length > 0) {
      const payload = JSON.stringify(savedStorage);
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        try {
          const restored = await evalInTarget(
            nextSw.webSocketDebuggerUrl,
            `typeof chrome !== "undefined" && chrome.storage?.local
              ? chrome.storage.local.set(${payload}).then(() => true)
              : false`,
            { timeoutMs: 2000 },
          );
          if (restored) break;
        } catch {
          // SW may still be initializing
        }
        await delay(50);
        nextSw = await waitForServiceWorker(cdpPort, { timeoutMs: 3000, extensionId: nextId });
      }
    }
  } else {
    const marker = `reload-${t0}-${Math.random().toString(36).slice(2, 8)}`;
    if (prevSw?.webSocketDebuggerUrl) {
      try {
        await sendCdp(
          prevSw.webSocketDebuggerUrl,
          "Runtime.evaluate",
          {
            expression: `globalThis.__sipReloadMarker = ${JSON.stringify(marker)}; setTimeout(() => chrome.runtime.reload(), 10); true;`,
            returnByValue: true,
          },
          2000,
        );
      } catch {
        // SW might tear down immediately during reload
      }
    } else {
      throw new Error("未找到运行中的扩展 Service Worker，请提供 outDir 走 CDP loadUnpacked");
    }

    const deadline = Date.now() + 10000;
    await delay(60);
    while (Date.now() < deadline) {
      try {
        const candidate = await findServiceWorker(cdpPort, prevId);
        if (candidate?.webSocketDebuggerUrl) {
          const current = await evalInTarget(
            candidate.webSocketDebuggerUrl,
            "globalThis.__sipReloadMarker || null",
            { timeoutMs: 1500 },
          );
          if (current !== marker) {
            nextSw = candidate;
            break;
          }
        }
      } catch {
        // SW is mid-restart
      }
      await delay(50);
    }
    if (!nextSw) {
      throw new Error("等待扩展 Service Worker 热重载超时 (10000ms)");
    }
    nextId = extractExtensionId(nextSw.url);
  }

  if (reloadFixtureTabs) {
    const targets = await listTargets(cdpPort);
    const fixturePages = targets.filter(
      (t) =>
        t.type === "page" &&
        (t.url.startsWith("http://127.0.0.1:") || t.url.startsWith("chrome-extension://")),
    );
    await Promise.allSettled(
      fixturePages.map((page) =>
        page.webSocketDebuggerUrl
          ? sendCdp(page.webSocketDebuggerUrl, "Page.reload", { ignoreCache: true }, 4000)
          : Promise.resolve(),
      ),
    );
  }

  return {
    extensionId: nextId,
    elapsedMs: Date.now() - t0,
    swUrl: nextSw.url,
  };
}
