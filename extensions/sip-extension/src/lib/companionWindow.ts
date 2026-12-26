/**
 * [INPUT]: 浏览器扩展接口、弹窗记录的来源标签和窗口编号。
 * [OUTPUT]: Safari 独立伴读窗绑定原窗口。仅允许读取该窗口的当前页。合并并发打开请求。
 * [POS]: 弹窗、后台和伴读页共用窗口规则。不保存网页、会话或窗口编号到磁盘。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getBrowserRuntime } from "./storage.ts";

type BrowserWindowApi = {
  runtime?: { getURL?: (name: string) => string };
  windows?: {
    create?: (options: { url: string; type: "popup"; width: number; height: number }) => Promise<{ id?: number } | undefined>;
    update?: (id: number, options: { focused: boolean }) => Promise<unknown>;
    onRemoved?: { addListener: (callback: (id: number) => void) => void };
  };
};

export function safariExtension(api = getBrowserRuntime() as BrowserWindowApi | undefined): boolean {
  return api?.runtime?.getURL?.("sidepanel.html")?.startsWith("safari-web-extension:") === true;
}

export function windowSource(search: string): number | undefined {
  const id = new URLSearchParams(search).get("sourceWindow");
  if (id === null) return undefined;
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id))) throw new Error("无效的伴读来源窗口");
  return Number(id);
}

export function activeSource(windowId?: number) {
  return windowId === undefined ? { active: true, currentWindow: true } : { active: true, windowId };
}

export function closeWithSource(id: number, close: () => void) {
  const api = getBrowserRuntime() as BrowserWindowApi | undefined;
  api?.windows?.onRemoved?.addListener((removed) => {
    if (removed === id) close();
  });
}

export function createCompanionWindows() {
  const opening = new Map<number, Promise<boolean>>();
  const panels = new Map<number, number>();
  let watching = false;
  function open(source: number, api = getBrowserRuntime() as BrowserWindowApi | undefined): Promise<boolean> {
    const windows = api?.windows;
    const page = api?.runtime?.getURL?.("sidepanel.html");
    if (!safariExtension(api) || !page || !windows?.create || !Number.isSafeInteger(source) || source < 0) {
      return Promise.resolve(false);
    }
    const pending = opening.get(source);
    if (pending) return pending;
    if (!watching && windows.onRemoved) {
      windows.onRemoved.addListener((id) => {
        for (const [origin, panel] of panels) {
          if (id === origin || id === panel) panels.delete(origin);
        }
      });
      watching = true;
    }
    const task = (async () => {
      const panel = panels.get(source);
      if (panel !== undefined && windows.update) {
        try {
          await windows.update(panel, { focused: true });
          return true;
        } catch {
          panels.delete(source);
        }
      }
      const created = await windows.create!({
        url: page + "?sourceWindow=" + source, type: "popup", width: 436, height: 760,
      });
      if (!created || created.id === source) return false;
      if (created.id !== undefined && watching) panels.set(source, created.id);
      return true;
    })().catch(() => false).finally(() => opening.delete(source));
    opening.set(source, task);
    return task;
  }
  return { open };
}
