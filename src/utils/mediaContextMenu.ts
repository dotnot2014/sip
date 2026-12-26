/**
 * [INPUT]: revealFileLabel 按系统显示文件位置。videoDownload 统一视频选择。播放时间和 sipSettings 提供字幕预览起点与双语初值。depends on nsh (Clipboard, openUrl), nsh/desktop (Menu, MenuItem), sipApi from ../api/client, notify/notifyFileSaved from ../store/appStore, LocalMediaMeta/MediaEpisode from ../types, and isMacPlatform/unwrapSocialProxyUrl from ./socialMeta
 * [OUTPUT]: 本机图片另可定位文件、复制路径。exports resolveCleanPublicMediaUrl, copyImageToClipboard, downloadMediaAsset, downloadEpisodeMedia, buildImageContextMenu, showImageContextMenu, buildVideoContextMenu, showVideoContextMenu, buildEpisodeMediaContextMenu, and showEpisodeMediaContextMenu
 * [POS]: Single zero-clutter native context-menu & media action hub powering images, inline social videos/GIFs, lightbox media, and MediaWorkspace audio/video players with SF Symbols and 120ms deduplication
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { revealFileLabel, localFilePath } from "./desktopFiles";
import { Clipboard, openUrl } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import { requestVideoDownload } from "../store/videoDownload";
import { t } from "./i18n";
import { sipApi } from "../api/client";
import {
  notify,
  sipSettings,
  notifyFileSaved,
  pushOptimisticDownloadTask,
  refreshActiveTasksNow,
} from "../store/appStore";
import type { LocalMediaMeta, MediaEpisode, VideoDownloadChoices } from "../types";
import { isMacPlatform, unwrapSocialProxyUrl } from "./socialMeta";

let lastPopupAt = 0;

function shouldSuppressDuplicatePopup(): boolean {
  const now = Date.now();
  if (now - lastPopupAt < 120) return true;
  lastPopupAt = now;
  return false;
}

function joinGroups(groups: MenuItem[][]): MenuItem[] {
  const nonEmpty = groups.filter((g) => g.length > 0);
  const out: MenuItem[] = [];
  for (let i = 0; i < nonEmpty.length; i += 1) {
    if (i > 0) out.push({ type: "separator" });
    out.push(...nonEmpty[i]);
  }
  return out;
}

function isLoopbackUrl(url: string): boolean {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(url);
}

/**
 * Unwraps Sip's local `/img-proxy` or `/media-proxy` shell and filters out non-public
 * URLs (`127.0.0.1`, `localhost`, `jike-video://`, `data:`, `file:`).
 * Falls back to `fallbackOrigin` when present and public.
 */
export function resolveCleanPublicMediaUrl(
  raw?: string | null,
  fallbackOrigin?: string | null
): string {
  const trimmed = (raw ?? "").trim();
  if (trimmed) {
    const unwrapped = unwrapSocialProxyUrl(trimmed).trim();
    if (
      /^https?:\/\//i.test(unwrapped) &&
      !isLoopbackUrl(unwrapped)
    ) {
      return unwrapped;
    }
  }
  const fb = (fallbackOrigin ?? "").trim();
  if (/^https?:\/\//i.test(fb) && !isLoopbackUrl(fb)) {
    return fb;
  }
  return "";
}

function resolveWatchUrl(vid: string, startSec = 0): string {
  if (vid.startsWith("bili:")) {
    const bvid = vid.slice(5);
    return `https://www.bilibili.com/video/${bvid}${startSec >= 5 ? `?t=${Math.floor(startSec)}` : ""}`;
  }
  if (vid.startsWith("ted:")) {
    return `https://www.ted.com/talks/${vid.slice(4)}`;
  }
  if (vid.startsWith("generic:") || vid.startsWith("ytdlp:") || vid.startsWith("local:")) {
    return "";
  }
  return `https://www.youtube.com/watch?v=${vid}${startSec >= 5 ? `&t=${Math.floor(startSec)}s` : ""}`;
}

export function canTimestampWatchUrl(vid?: string | null): boolean {
  if (!vid) return false;
  return !vid.startsWith("ted:") && !vid.startsWith("generic:") && !vid.startsWith("ytdlp:") && !vid.startsWith("local:");
}

export async function copyImageToClipboard(
  src: string,
  opts?: { referer?: string }
): Promise<void> {
  const target = (src ?? "").trim();
  if (!target) return;
  try {
    const res = await sipApi.copyMediaImage({
      url: target,
      ...(opts?.referer ? { referer: opts.referer } : {}),
    });
    await Clipboard.writeImage(res.dataUrl);
    notify(t("imageAction.copied"));
  } catch (e) {
    notify(t("imageAction.failed", { error: String(e) }), "error");
  }
}

interface AssetRequest {
  url: string;
  kind: "image" | "video" | "audio";
  isGif?: boolean;
  title?: string;
  referer?: string;
  originUrl?: string | null;
}

export async function downloadMediaAsset(opts: AssetRequest): Promise<void> {
  if (!opts.url?.trim()) return;
  if (opts.kind === "video" && !opts.isGif) {
    return requestVideoDownload({
      title: opts.title?.trim() || t("media.saveVideoName"),
      start: () => void saveAsset(opts),
    });
  }
  return saveAsset(opts);
}

async function saveAsset(opts: AssetRequest) {
  const target = opts.url.trim();
  const label = opts.kind === "image"
    ? "图片"
    : opts.kind === "audio"
      ? "音频"
      : opts.isGif
        ? "GIF"
        : "视频";
  try {
    const res = await sipApi.downloadMediaAsset({
      url: target,
      kind: opts.kind,
      ...(opts.title ? { title: opts.title } : {}),
      ...(opts.referer ? { referer: opts.referer } : {}),
      ...(opts.originUrl ? { originUrl: opts.originUrl } : {}),
    });
    if (res.started && res.taskId) {
      pushOptimisticDownloadTask(res.taskId, res.title || opts.title || label);
      void refreshActiveTasksNow();
      return;
    }
    if (res.path) {
      notifyFileSaved(opts.kind === "image" ? t("imageAction.saved", { name: res.fileName || "" }) : `已保存${label}：${res.fileName || ""}`, res.path);
    }
  } catch (e) {
    notify(opts.kind === "image" ? t("imageAction.failed", { error: String(e) }) : `下载${label}失败：${String(e)}`, "error");
  }
}

export async function downloadEpisodeMedia(
  ep: Pick<MediaEpisode, "id" | "title" | "videoId" | "audioUrl" | "origin">,
  playbackSec?: number,
): Promise<void> {
  if (ep.videoId?.trim()) {
    const settings = sipSettings();
    const showing = playbackSec !== undefined && settings.videoSubtitleOverlay !== false;
    return requestVideoDownload({
      playbackSec,
      playerContent: showing && settings.subtitleMode !== "zh"
        ? (settings.subtitleMode === "en" ? "original" : "bilingual") : undefined,
      originalFirst: settings.subtitleOrder === "orig-first",
      title: ep.title,
      episodeId: ep.id,
      local: ep.origin === "local" || ep.videoId.trim().startsWith("local:"),
      start: choices => void startEpisode(ep, choices),
    });
  }
  return startEpisode(ep);
}

async function startEpisode(ep: Pick<MediaEpisode, "id" | "title">, choices?: VideoDownloadChoices) {
  try {
    const res = await sipApi.exportEpisodeMedia(ep.id, choices);
    if (res.done && res.path) {
      notifyFileSaved(`已保存：${res.fileName || ep.title}`, res.path);
      return;
    }
    if (res.alreadyRunning) {
      notify("正在下载中，可在右下角查看进度");
      void refreshActiveTasksNow();
      return;
    }
    if (res.started && res.taskId) {
      pushOptimisticDownloadTask(res.taskId, ep.title);
      void refreshActiveTasksNow();
      return;
    }
    notify("已开始后台下载，可在右下角查看进度");
  } catch (e) {
    notify(`下载失败：${String(e)}`, "error");
  }
}

export function isLocalImage(src: string) {
  return /^(?:file:\/\/|\/|[a-z]:[\\/])/i.test(src.trim());
}

export async function revealImage(src: string) {
  if (!isLocalImage(src)) return;
  try { await sipApi.revealChatVideo(src); }
  catch (e) { notify(t("imageAction.failed", { error: String(e) }), "error"); }
}

export interface ImageContextMenuOptions {
  src: string;
  title?: string;
  originUrl?: string | null;
  referer?: string;
  onZoom?: () => void;
  onCopy?: () => void;
  onDownload?: () => void;
  onCopyLink?: (url: string) => void;
  onOpenExternal?: (url: string) => void;
}

export function buildImageContextMenu(opts: ImageContextMenuOptions): MenuItem[] {
  const cleanImgUrl = resolveCleanPublicMediaUrl(opts.src);
  const cleanOrigin = resolveCleanPublicMediaUrl(opts.originUrl);
  const openHref = cleanImgUrl || cleanOrigin;

  const group1: MenuItem[] = [
    {
      label: t("imageAction.copy"),
      symbol: "doc.on.doc",
      onSelect: () => {
        if (opts.onCopy) opts.onCopy();
        else void copyImageToClipboard(opts.src, { referer: opts.referer || cleanOrigin || undefined });
      },
    },
    {
      label: t("imageAction.download"),
      symbol: "arrow.down.circle",
      onSelect: () => {
        if (opts.onDownload) opts.onDownload();
        else
          void downloadMediaAsset({
            url: opts.src,
            kind: "image",
            title: opts.title,
            referer: opts.referer || cleanOrigin || undefined,
            originUrl: cleanOrigin || undefined,
          });
      },
    },
  ];

  const group2: MenuItem[] = [];
  if (isLocalImage(opts.src)) {
    group2.push({
      label: t("imageAction.reveal"), symbol: "folder",
      onSelect: () => void revealImage(opts.src),
    }, {
      label: t("imageAction.path"), symbol: "doc.on.clipboard",
      onSelect: () => {
        void Clipboard.write({ text: localFilePath(opts.src) }).then(
          () => notify(t("imageAction.copiedPath")),
          error => notify(t("imageAction.failed", { error: String(error) }), "error")
        );
      },
    });
  }
  if (cleanImgUrl) {
    group2.push({
      label: t("imageAction.link"),
      symbol: "link",
      onSelect: () => {
        if (opts.onCopyLink) opts.onCopyLink(cleanImgUrl);
        else {
          void Clipboard.write({ text: cleanImgUrl });
          notify(t("imageAction.copiedLink"));
        }
      },
    });
  }
  if (opts.onZoom) {
    group2.push({
      label: t("imageAction.zoom"),
      symbol: "arrow.up.left.and.arrow.down.right",
      onSelect: opts.onZoom,
    });
  }
  if (openHref) {
    group2.push({
      label: t("imageAction.browser"),
      symbol: "safari",
      onSelect: () => {
        if (opts.onOpenExternal) opts.onOpenExternal(openHref);
        else void openUrl(openHref);
      },
    });
  }

  return joinGroups([group1, group2]);
}

export function showImageContextMenu(
  opts: ImageContextMenuOptions,
  pos?: { x: number; y: number }
): void {
  if (!opts.src?.trim() || shouldSuppressDuplicatePopup()) return;
  const items = buildImageContextMenu(opts);
  if (items.length > 0) void Menu.popup(items, pos);
}

export interface VideoContextMenuOptions {
  url: string;
  isGif?: boolean;
  title?: string;
  originUrl?: string | null;
  referer?: string;
  onFullscreen?: () => void;
  onDownload?: () => void;
  onCopyLink?: (url: string) => void;
  onOpenExternal?: (url: string) => void;
}

export function buildVideoContextMenu(opts: VideoContextMenuOptions): MenuItem[] {
  const cleanVideoUrl = resolveCleanPublicMediaUrl(opts.url);
  const cleanOrigin = resolveCleanPublicMediaUrl(opts.originUrl);
  const copyUrl = cleanVideoUrl || cleanOrigin;
  const isOriginFallback = !cleanVideoUrl && Boolean(cleanOrigin);
  const openHref = cleanOrigin || cleanVideoUrl;

  const group1: MenuItem[] = [
    {
      label: opts.isGif ? "下载 GIF" : t("media.saveMenu"),
      symbol: "arrow.down.circle",
      onSelect: () => {
        if (opts.onDownload) opts.onDownload();
        else
          void downloadMediaAsset({
            url: opts.url,
            kind: "video",
            isGif: opts.isGif,
            title: opts.title,
            referer: opts.referer || cleanOrigin || undefined,
            originUrl: cleanOrigin || undefined,
          });
      },
    },
  ];

  const group2: MenuItem[] = [];
  if (copyUrl) {
    group2.push({
      label: isOriginFallback ? "复制原帖链接" : "复制视频链接",
      symbol: "link",
      onSelect: () => {
        if (opts.onCopyLink) opts.onCopyLink(copyUrl);
        else {
          void Clipboard.write({ text: copyUrl });
          notify(isOriginFallback ? "已复制原帖链接" : "已复制视频链接");
        }
      },
    });
  }
  if (opts.onFullscreen) {
    group2.push({
      label: "全屏播放",
      symbol: "arrow.up.left.and.arrow.down.right",
      onSelect: opts.onFullscreen,
    });
  }
  if (openHref) {
    group2.push({
      label: "在浏览器打开",
      symbol: "safari",
      onSelect: () => {
        if (opts.onOpenExternal) opts.onOpenExternal(openHref);
        else void openUrl(openHref);
      },
    });
  }

  return joinGroups([group1, group2]);
}

export function showVideoContextMenu(
  opts: VideoContextMenuOptions,
  pos?: { x: number; y: number }
): void {
  if (!opts.url?.trim() || shouldSuppressDuplicatePopup()) return;
  const items = buildVideoContextMenu(opts);
  if (items.length > 0) void Menu.popup(items, pos);
}

export interface EpisodeMediaContextMenuOptions {
  episode: Pick<MediaEpisode, "id" | "title" | "origin" | "guid" | "videoId" | "audioUrl" | "link">;
  localMeta?: LocalMediaMeta | null;
  currentTimeSec?: number;
  isMac?: boolean;
  onRevealLocal?: () => void;
  onDownload?: () => void;
  onCopyText?: (text: string, message: string) => void;
  onOpenExternal?: (url: string) => void;
}

export function buildEpisodeMediaContextMenu(
  opts: EpisodeMediaContextMenuOptions
): MenuItem[] {
  const ep = opts.episode;
  const isLocal = ep.origin === "local" || ep.guid.startsWith("local:");
  const mac = opts.isMac ?? isMacPlatform();
  const copyText = (text: string, msg: string) => {
    if (opts.onCopyText) opts.onCopyText(text, msg);
    else {
      void Clipboard.write({ text });
      notify(msg);
    }
  };
  const openExternal = (url: string) => {
    if (opts.onOpenExternal) opts.onOpenExternal(url);
    else void openUrl(url);
  };

  if (isLocal) {
    const localPath =
      opts.localMeta?.resolvedPath ||
      opts.localMeta?.sourcePath ||
      (ep.guid.startsWith("local:") ? ep.guid.slice("local:".length).trim() : "");
    const items: MenuItem[] = [];
    if (ep.videoId && !opts.localMeta?.missing) {
      items.push({
        label: t("media.saveLocal"),
        symbol: "square.and.arrow.down",
        onSelect: () => opts.onDownload ? opts.onDownload() : void downloadEpisodeMedia(ep, opts.currentTimeSec),
      });
    }
    if (opts.onRevealLocal) {
      items.push({
        label: revealFileLabel(mac),
        symbol: "folder",
        onSelect: opts.onRevealLocal,
      });
    }
    if (localPath) {
      items.push({
        label: "复制文件路径",
        symbol: "doc.on.doc",
        onSelect: () => copyText(localPath, "已复制文件路径"),
      });
    }
    return items;
  }

  // Online video episode (YouTube / Bilibili / TED / Generic yt-dlp)
  if (ep.videoId) {
    const vid = ep.videoId;
    const baseWatch = resolveCleanPublicMediaUrl(
      resolveWatchUrl(vid, 0) || ep.link
    );
    const curSec = Math.floor(opts.currentTimeSec ?? 0);
    const timedWatch =
      curSec >= 5 && canTimestampWatchUrl(vid)
        ? resolveCleanPublicMediaUrl(resolveWatchUrl(vid, curSec))
        : "";

    const group1: MenuItem[] = [
      {
        label: t("media.saveMenu"),
        symbol: "arrow.down.circle",
        onSelect: () => {
          if (opts.onDownload) opts.onDownload();
          else void downloadEpisodeMedia(ep, opts.currentTimeSec);
        },
      },
    ];
    const group2: MenuItem[] = [];
    if (timedWatch && timedWatch !== baseWatch) {
      group2.push({
        label: "复制当前时间点链接",
        symbol: "clock",
        onSelect: () => copyText(timedWatch, "已复制当前时间点链接"),
      });
    }
    if (baseWatch) {
      group2.push({
        label: "复制视频链接",
        symbol: "link",
        onSelect: () => copyText(baseWatch, "已复制视频链接"),
      });
      group2.push({
        label: "在浏览器打开",
        symbol: "safari",
        onSelect: () => openExternal(baseWatch),
      });
    }
    return joinGroups([group1, group2]);
  }

  // Podcast / audio episode
  const cleanAudio = resolveCleanPublicMediaUrl(ep.audioUrl);
  const cleanPage = resolveCleanPublicMediaUrl(ep.link);
  const group1: MenuItem[] = [];
  if (ep.audioUrl) {
    group1.push({
      label: "下载音频",
      symbol: "arrow.down.circle",
      onSelect: () => {
        if (opts.onDownload) opts.onDownload();
        else void downloadEpisodeMedia(ep);
      },
    });
  }
  const group2: MenuItem[] = [];
  if (cleanAudio) {
    group2.push({
      label: "复制音频链接",
      symbol: "link",
      onSelect: () => copyText(cleanAudio, "已复制音频链接"),
    });
  }
  if (cleanPage && cleanPage !== cleanAudio) {
    group2.push({
      label: "复制节目页面链接",
      symbol: "doc.on.doc",
      onSelect: () => copyText(cleanPage, "已复制节目页面链接"),
    });
  }
  const openHref = cleanPage || cleanAudio;
  if (openHref) {
    group2.push({
      label: "在浏览器打开",
      symbol: "safari",
      onSelect: () => openExternal(openHref),
    });
  }
  return joinGroups([group1, group2]);
}

export function showEpisodeMediaContextMenu(
  opts: EpisodeMediaContextMenuOptions,
  pos?: { x: number; y: number }
): void {
  if (shouldSuppressDuplicatePopup()) return;
  const items = buildEpisodeMediaContextMenu(opts);
  if (items.length > 0) void Menu.popup(items, pos);
}
