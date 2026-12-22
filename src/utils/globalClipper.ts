/**
 * [INPUT]: depends on Clipboard, Notifications, signal from "nsh", sipApi from "../api/client", trackClientActivity from "../store/activity", captureGlobalFeedback 和 showGlobalFeedback 取自 "../store/globalHud", classifyClipboardUrl from "./format", and formatGlobalShortcutLabel from "./globalShortcuts"
 * [OUTPUT]: exports DEFAULT_GLOBAL_CLIP_SHORTCUT, globalClipBusy, ClippedMediaResult, ClippedSnippetResult, formatShortcutLabel, initGlobalClipNotifications, triggerGlobalClipboardClip, and triggerGlobalClipboardOpen
 * [POS]: Jot-style clipboard clipper & instant-reader actions invoked by system-wide global shortcuts (⌥⌘O silent clip / optional openClipboard) with floating desktop HUD + in-app toast + system notification「查看」direct-open routing on every success branch
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, Notifications, signal } from "nsh";
import { sipApi } from "../api/client";
import { trackClientActivity } from "../store/activity";
import { captureGlobalFeedback, showGlobalFeedback } from "../store/globalHud";
import { classifyClipboardUrl, type ClassifiedClipboardUrl } from "./format";
import { formatGlobalShortcutLabel } from "./globalShortcuts";

export const DEFAULT_GLOBAL_CLIP_SHORTCUT = "alt+mod+o";

export const globalClipBusy = signal(false);

let lastClipText = "";
let lastClipAt = 0;
let noticeSeq = 0;
const MAX_PENDING_NOTICES = 20;
const pendingNoticeActions = new Map<string, () => void>();

export type ClipUrlFolderResult = Awaited<ReturnType<typeof sipApi.clipUrlToFolder>>;

export interface ClippedMediaResult {
  showId?: string;
  episodeId?: string;
  title?: string;
}

export interface ClippedSnippetResult {
  id: string;
  quoteOrig?: string;
}

export interface GlobalClipHandlers {
  notify: (msg: string, tone?: "info" | "error") => void;
  saveSnippet: (text: string) => Promise<ClippedSnippetResult | null | void>;
  subscribeMediaUrl: (url: string) => Promise<ClippedMediaResult | null | void>;
  onClippedResult?: (res: ClipUrlFolderResult) => void;
  onClippedFolderReady?: () => Promise<void>;
  onOpenClippedArticle?: (res: ClipUrlFolderResult) => void | Promise<void>;
  onOpenClippedMedia?: (res: ClippedMediaResult | null, url: string) => void | Promise<void>;
  onOpenClippedSnippet?: (res: ClippedSnippetResult | null) => void | Promise<void>;
}

export interface GlobalOpenClipboardHandlers {
  notify: (msg: string, tone?: "info" | "error") => void;
  focusWindow: () => void;
  routeClipboardHit: (hit: ClassifiedClipboardUrl) => void;
  openRawUrl: (url: string) => void;
}

export function formatShortcutLabel(shortcut: string): string {
  return formatGlobalShortcutLabel(shortcut);
}

export function initGlobalClipNotifications(): () => void {
  try {
    return Notifications.on("press", ({ id }) => {
      const act = pendingNoticeActions.get(id);
      if (act) {
        pendingNoticeActions.delete(id);
        act();
      }
    });
  } catch {
    return () => {};
  }
}

function shortHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "") || url;
  } catch {
    return url.length > 42 ? `${url.slice(0, 42)}…` : url;
  }
}

function rememberNoticeAction(id: string, onPress: () => void) {
  pendingNoticeActions.set(id, onPress);
  while (pendingNoticeActions.size > MAX_PENDING_NOTICES) {
    const oldest = pendingNoticeActions.keys().next().value;
    if (oldest === undefined) break;
    pendingNoticeActions.delete(oldest);
  }
}

async function sendSilentSystemNotice(title: string, body: string, onPress?: () => void) {
  try {
    const perm = await Notifications.permission();
    if (perm === "granted") {
      const id = `sip-clip-${Date.now()}-${++noticeSeq}`;
      const shown = await Notifications.show({ id, title, body });
      if (shown && onPress) {
        rememberNoticeAction(id, onPress);
      }
    }
  } catch {
    // Ignore when system notifications are unavailable
  }
}

export async function triggerGlobalClipboardClip(handlers: GlobalClipHandlers): Promise<boolean> {
  const feedback = captureGlobalFeedback();
  if (globalClipBusy()) {
    feedback({
      tone: "info",
      title: "正在处理上一条剪藏",
      detail: "请稍候片刻",
    });
    return false;
  }

  let raw = "";
  try {
    raw = (await Clipboard.readText()).trim();
  } catch {
    feedback({
      tone: "error",
      title: "无法读取系统剪贴板",
      detail: "请检查系统剪贴板权限",
    });
    return false;
  }

  if (!raw) {
    feedback({
      tone: "info",
      title: "剪贴板为空",
      detail: "先复制任意链接或段落再按快捷键",
    });
    return false;
  }

  const preview = raw.length > 36 ? `${raw.slice(0, 36)}…` : raw;
  const now = Date.now();
  if (raw === lastClipText && now - lastClipAt < 2500) {
    feedback({
      tone: "info",
      title: "刚刚已剪藏过此内容",
      detail: preview,
    });
    return false;
  }
  lastClipText = raw;
  lastClipAt = now;

  globalClipBusy.set(true);
  const hit = classifyClipboardUrl(raw);
  const isBareUrl = /^https?:\/\/\S+$/i.test(raw);
  const targetUrl = hit?.url ?? (isBareUrl ? raw : null);

  if (hit?.kind === "media" && targetUrl) {
    const host = shortHost(targetUrl);
    feedback({
      tone: "loading",
      title: "正在后台收藏音视频…",
      detail: host,
    });
    try {
      const mediaRes =
        (await trackClientActivity(
          {
            id: `clip-media-${Date.now()}`,
            kind: "sync",
            title: "快捷收藏音视频",
            runningMessage: targetUrl,
            doneMessage: "已收入音视频列表",
          },
          async () => handlers.subscribeMediaUrl(targetUrl)
        )) ?? null;
      const mediaTitle = mediaRes?.title?.trim() || host;
      const openMedia = handlers.onOpenClippedMedia
        ? () => {
            void handlers.onOpenClippedMedia?.(mediaRes, targetUrl);
          }
        : undefined;
      feedback({
        tone: "success",
        title: "已收入 Sip · 音视频",
        detail: mediaTitle,
        inAppMessage: mediaRes?.title?.trim()
          ? `已收入音视频「${mediaTitle}」`
          : "已后台收入音视频到 Sip",
        action: openMedia ? { label: "查看", onPress: openMedia } : undefined,
      });
      await sendSilentSystemNotice("已收入 Sip · 音视频", mediaTitle, openMedia);
      return true;
    } catch (e) {
      const msg = String(e).replace(/^Error:\s*/i, "");
      feedback({
        tone: "error",
        title: "音视频收藏失败",
        detail: msg || host,
      });
      return false;
    } finally {
      globalClipBusy.set(false);
    }
  }

  if (targetUrl) {
    const host = shortHost(targetUrl);
    feedback({
      tone: "loading",
      title: "正在静默剪藏…",
      detail: host,
    });
    try {
      const res = await trackClientActivity(
        {
          id: `clip-web-${Date.now()}`,
          kind: "sync",
          title: "快捷抓取网页全文",
          runningMessage: targetUrl,
          doneMessage: "已收入本地剪藏",
        },
        async () => sipApi.clipUrlToFolder(targetUrl)
      );
      const title = res?.title?.trim() || host;
      handlers.onClippedResult?.(res);
      const openArticleAction = handlers.onOpenClippedArticle
        ? () => {
            void handlers.onOpenClippedArticle?.(res);
          }
        : undefined;
      feedback({
        tone: "success",
        title: "已收入 Sip 剪藏",
        detail: title,
        inAppMessage: `已收入「${title}」，抽空在剪藏细品`,
        action: openArticleAction ? { label: "查看", onPress: openArticleAction } : undefined,
      });
      await sendSilentSystemNotice("已收入 Sip 剪藏", title, openArticleAction);
      if (handlers.onClippedFolderReady) {
        void handlers.onClippedFolderReady();
      }
      return true;
    } catch (e) {
      const msg = String(e).replace(/^Error:\s*/i, "");
      feedback({
        tone: "error",
        title: "剪藏失败",
        detail: msg || host,
      });
      await sendSilentSystemNotice("Sip 抓取受限", msg || targetUrl);
      return false;
    } finally {
      globalClipBusy.set(false);
    }
  }

  // Plain text snippet → save directly as a quick highlight/thought
  if (raw.length >= 4) {
    try {
      const snippetRes = (await handlers.saveSnippet(raw)) ?? null;
      const openSnippetAction = handlers.onOpenClippedSnippet
        ? () => {
            void handlers.onOpenClippedSnippet?.(snippetRes);
          }
        : undefined;
      feedback({
        tone: "success",
        title: "已收入随手闪念",
        detail: preview,
        inAppMessage: "已收入随手闪念到金句本",
        action: openSnippetAction ? { label: "查看", onPress: openSnippetAction } : undefined,
      });
      await sendSilentSystemNotice("已收入 Sip 金句本", preview, openSnippetAction);
      return true;
    } catch (e) {
      feedback({
        tone: "error",
        title: "保存闪念失败",
        detail: String(e).replace(/^Error:\s*/i, ""),
      });
      return false;
    } finally {
      globalClipBusy.set(false);
    }
  }

  feedback({
    tone: "info",
    title: "未识别到可剪藏内容",
    detail: "请复制链接或 4 字以上文本",
  });
  globalClipBusy.set(false);
  return false;
}

export async function triggerGlobalClipboardOpen(
  handlers: GlobalOpenClipboardHandlers
): Promise<boolean> {
  let raw = "";
  try {
    raw = (await Clipboard.readText()).trim();
  } catch {
    showGlobalFeedback({
      tone: "error",
      title: "无法读取系统剪贴板",
      detail: "请检查系统剪贴板权限",
    });
    return false;
  }

  if (!raw) {
    showGlobalFeedback({
      tone: "info",
      title: "剪贴板为空",
      detail: "先复制文章、推文或视频链接再按快捷键",
    });
    return false;
  }

  const hit = classifyClipboardUrl(raw);
  if (hit) {
    handlers.focusWindow();
    handlers.notify("正在打开剪贴板链接…");
    handlers.routeClipboardHit(hit);
    return true;
  }

  if (/^https?:\/\/\S+$/i.test(raw)) {
    handlers.focusWindow();
    handlers.notify("正在打开剪贴板链接…");
    handlers.openRawUrl(raw);
    return true;
  }

  showGlobalFeedback({
    tone: "info",
    title: "剪贴板中未检测到链接",
    detail: "先复制文章、推文或视频链接再按快捷键",
  });
  return false;
}
