/**
 * [INPUT]: 内容脚本提供当前网页正文。后台返回保存编号和打开结果。
 * [OUTPUT]: YouTube 视频以单集编号确认入库。ClipDocument 传递首发时间、正文范围、视频/封面与 X 连续自回复。installClipReceipt 返回各剪藏入口共用的请求函数和换页重置方法。
 * [POS]: 在来源页合并并发请求。只有点击回执才按编号打开 Sip。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getBrowserRuntime, sendBgMessage } from "./storage.ts";

// 只传当前视频编号，避免播放列表触发整组订阅。
export function youtubeWatchUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (!/(^|\.)youtube\.com$/.test(url.hostname) || !/^https?:$/.test(url.protocol)) return null;
    const id = url.pathname === "/watch" ? url.searchParams.get("v") : /^\/shorts\/([\w-]+)/.exec(url.pathname)?.[1];
    return id && /^[\w-]{11}$/.test(id) ? "https://www.youtube.com/watch?v=" + id : null;
  } catch { return null; }
}

export interface ClipDocument {
  kind?: "media";
  url: string;
  title?: string;
  html?: string;
  markdown?: string;
  author?: string;
  published?: string;
  clipScope?: "article";
  siteName?: string;
  excerpt?: string;
  videoUrl?: string;
  cover?: string;
  xThreadReplies?: Array<{ statusUrl?: string; html: string }>;
  idempotencyKey?: string;
}

export interface ClipResult {
  episodeId?: string;
  ok: boolean;
  articleId?: string;
  standalone?: boolean;
  markdown?: string;
  filename?: string;
  error?: string;
}

type ExtractPage = () => ClipDocument | Promise<ClipDocument>;
type ClipCommand =
  | { type: "SIP_CLIP_INGEST"; page: ClipDocument }
  | { type: "SIP_CLIP_OPEN"; articleId?: string; episodeId?: string; url?: string };
type Receipt = {
  label: string;
  pending?: boolean;
  error?: string;
  action?: string;
  run?: () => Promise<ClipResult>;
  secondaryAction?: string;
  secondaryRun?: () => Promise<ClipResult>;
};

const RECEIPT_MS = 5500;
const moved = { ok: false, error: "页面已切换，请在当前页重新剪藏" };

export function createClipSession(
  extract: ExtractPage,
  send: (command: ClipCommand) => Promise<ClipResult>,
  show: (receipt: Receipt | null) => void,
  href = () => location.href,
  now = Date.now,
) {
  let current: {
    url: string;
    saving?: Promise<ClipResult>;
    opening?: Promise<ClipResult>;
    saved?: ClipResult;
    savedAt?: number;
  } | undefined;

  const reset = () => {
    current = undefined;
    show(null);
  };

  function requestClip(sourceUrl?: string): Promise<ClipResult> {
    const url = href();
    if (sourceUrl && sourceUrl !== url) return Promise.resolve(moved);
    if (!current || current.url !== url) {
      reset();
      current = { url };
    }
    const page = current;
    const active = () => {
      if (page === current && href() !== url) reset();
      return page === current;
    };
    if (page.saving) return page.saving;
    if (page.opening) return page.opening;

    // -- 打开失败只重试打开，不重新提取正文或写入文件。 --
    const open = (target: { articleId?: string; episodeId?: string }): Promise<ClipResult> => {
      const valid = target.episodeId
        ? page.saved?.episodeId === target.episodeId
        : page.saved?.articleId === target.articleId;
      if (!active() || !valid) return Promise.resolve(moved);
      if (page.opening) return page.opening;
      show({ label: "正在打开 Sip…", pending: true });
      const cmd: ClipCommand = target.episodeId
        ? { type: "SIP_CLIP_OPEN", episodeId: target.episodeId, url }
        : { type: "SIP_CLIP_OPEN", articleId: target.articleId };
      page.opening = send(cmd)
        .catch((err): ClipResult => ({ ok: false, error: String(err) }))
        .then((result) => {
          if (!active()) return moved;
          show(result?.ok ? null : {
            label: target.episodeId ? "视频已保存，打开失败" : "已剪藏，打开失败",
            error: result?.error,
            action: "重试",
            run: () => open(target),
          });
          return result;
        })
        .finally(() => { page.opening = undefined; });
      return page.opening;
    };

    const downloadMd = (markdown: string, filename: string): Promise<ClipResult> => {
      try {
        const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = blobUrl;
        a.download = filename || "sip-clip.md";
        a.click();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
        return Promise.resolve({ ok: true, standalone: true });
      } catch (err) {
        return Promise.resolve({ ok: false, error: String(err) });
      }
    };

    const saved = (result: ClipResult) => {
      const epId = result.episodeId?.trim();
      if (epId) {
        show({
          label: "视频已保存到 Sip",
          action: "在 Sip 中看",
          run: () => open({ episodeId: epId }),
        });
        return;
      }
      if (result.standalone && result.markdown) {
        const md = result.markdown;
        const filename = result.filename || "sip-clip.md";
        show({
          label: "已暂存到本地（未连接 Sip）",
          action: "复制 MD",
          run: async () => {
            try {
              await navigator.clipboard?.writeText(md);
              return { ok: true, standalone: true };
            } catch {
              return { ok: false, error: "复制失败" };
            }
          },
          secondaryAction: "下载 .md",
          secondaryRun: () => downloadMd(md, filename),
        });
        return;
      }
      const id = result.articleId?.trim();
      show({
        label: "已剪藏到 Sip",
        action: id ? "在 Sip 中读" : undefined,
        run: id ? () => open({ articleId: id }) : undefined,
      });
    };
    if (page.saved && page.savedAt !== undefined && now() - page.savedAt < RECEIPT_MS) {
      saved(page.saved);
      return Promise.resolve(page.saved);
    }

    page.saved = undefined;
    show({ label: "正在剪藏…", pending: true });
    page.saving = (async (): Promise<ClipResult> => {
      try {
        const doc = await extract();
        if (!active()) return moved;
        if (!doc || !doc.url) throw new Error("未能读取当前页面");
        if (doc.url !== url) { reset(); return moved; }
        if (doc.kind !== "media" && !doc.html?.trim() && !doc.markdown?.trim()) throw new Error("当前页面没有可读取的正文");
        const result = await send({ type: "SIP_CLIP_INGEST", page: doc });
        if (!active()) return moved;
        if (!result?.ok) throw new Error(result?.error || "未收到保存确认");
        if (doc.kind === "media" && !result.episodeId?.trim()) throw new Error("Sip 没有返回单集编号，请重试");
        page.saved = result;
        page.savedAt = now();
        saved(result);
        return result;
      } catch (err) {
        if (!active()) return moved;
        const error = err instanceof Error ? err.message : "剪藏失败";
        show({
          label: "剪藏失败",
          error,
          action: "重试",
          run: () => active() ? requestClip(url) : Promise.resolve(moved),
        });
        return { ok: false, error };
      }
    })().finally(() => { page.saving = undefined; });
    return page.saving;
  }

  return Object.assign(requestClip, { reset });
}

// -- 一次仅显示一条。页面本身不能读写按钮或注入回执内容。 --
function createReceiptView() {
  let dispose = () => {};
  return (receipt: Receipt | null) => {
    dispose();
    if (!receipt) return;
    const host = document.createElement("div");
    host.className = "sip-ext-root";
    host.style.cssText = "position:fixed;inset:auto 12px max(24px,env(safe-area-inset-bottom)) 12px;z-index:2147483646;display:flex;justify-content:center;pointer-events:none";
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      .notice { pointer-events:auto;display:flex;align-items:center;gap:8px;padding:6px 14px;min-height:28px;
        border:1px solid #ffffff26;border-radius:14px;color:#fffdf9;background:#292622;
        box-shadow:0 4px 15px #0002;font:14px/1.45 system-ui,sans-serif }
      button { appearance:none;cursor:pointer;border:0;background:none;color:#ffbc86;
        font:inherit;font-weight:600;padding:5px 0;white-space:nowrap }
      button:is(:hover,:focus-visible) { text-decoration:underline }
      @media(prefers-color-scheme:dark) {
        .notice { color:#292622;background:#fffaf3 }
        button { color:#913a0a }
      }`;
    const notice = document.createElement("div");
    notice.className = "notice";
    notice.setAttribute("role", "status");
    notice.textContent = receipt.label;
    if (receipt.error) {
      notice.title = receipt.error;
      notice.append(" · " + receipt.error.slice(0, 96));
    }
    if (receipt.action && receipt.run) {
      const action = document.createElement("button");
      action.type = "button";
      action.textContent = receipt.action;
      action.onmousedown = (event) => event.preventDefault();
      action.onclick = (event) => {
        if (event.isTrusted) void receipt.run?.();
      };
      notice.append(" · ", action);
    }
    if (receipt.secondaryAction && receipt.secondaryRun) {
      const sec = document.createElement("button");
      sec.type = "button";
      sec.textContent = receipt.secondaryAction;
      sec.onmousedown = (event) => event.preventDefault();
      sec.onclick = (event) => {
        if (event.isTrusted) void receipt.secondaryRun?.();
      };
      notice.append(" · ", sec);
    }
    root.append(style, notice);
    const pending = receipt.pending;
    const mount = () => (document.fullscreenElement ?? document.documentElement).append(host);
    const reveal = window.setTimeout(mount, pending ? 350 : 0);
    document.addEventListener("fullscreenchange", mount);
    let timer: number | undefined;
    dispose = () => {
      window.clearTimeout(reveal);
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
      document.removeEventListener("fullscreenchange", mount);
      host.remove();
    };
    const schedule = () => {
      window.clearTimeout(timer);
      if (!document.hidden && !root.activeElement && !notice.matches(":hover")) {
        timer = window.setTimeout(dispose, receipt.error ? 9000 : RECEIPT_MS);
      }
    };
    if (!pending) {
      const pause = () => window.clearTimeout(timer);
      notice.onmouseenter = pause;
      notice.addEventListener("focusin", pause);
      notice.onmouseleave = schedule;
      notice.addEventListener("focusout", schedule);
      document.addEventListener("visibilitychange", schedule);
      schedule();
    }
  };
}

export function installClipReceipt(extract: ExtractPage) {
  const request = createClipSession(extract, sendBgMessage<ClipResult>, createReceiptView());
  window.addEventListener("pagehide", request.reset);
  getBrowserRuntime()?.runtime?.onMessage.addListener((raw, _sender, reply) => {
    const msg = raw as { type?: string; sourceUrl?: string } | null;
    if (msg?.type !== "CLIP_PAGE_WITH_RECEIPT") return undefined;
    const result = request(msg.sourceUrl);
    if (typeof (globalThis as { browser?: unknown }).browser !== "undefined") return result;
    void result.then(reply);
    return true;
  });
  return request;
}
