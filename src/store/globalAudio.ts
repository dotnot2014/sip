/**
 * [INPUT]: depends on AudioPlayer/computed/signal from "nsh", sipApi from "../api/client", toFileUrl from "../utils/desktopFiles", onBeforeTtsStart/sipTts from "../utils/ttsController", notify/openEpisodeFromCommand/translatedTitles/activeEpisodeDetail/episodes/sipSettings/unifiedSettings/updateSipTypography from "./appStore", and EpisodeDetail from "../types"
 * [OUTPUT]: exports GlobalAudioEpisode, globalEpisode, globalAudioPlaying, globalAudioBuffering, globalAudioResolving, globalAudioResolvingMeta, globalAudioTime, globalAudioDuration, globalAudioRate, MINI_PLAYER_RATES, isGlobalEpisodeActive, playEpisodeInMiniPlayer, handoffEpisodeToMiniPlayer, toggleGlobalEpisodePlay, pauseGlobalEpisode, seekGlobalEpisode, skipGlobalEpisode, setGlobalAudioRate, stopGlobalEpisode, openGlobalEpisodeDetail, consumeEpisodeHandoff
 * [POS]: Global persistent podcast audio session enabling one-click floating timestamp playback from Learning Assistant and Highlights, seamless background handoff when leaving MediaWorkspace, mutual exclusion with Daily Briefing and read-aloud TTS, and exact-timestamp jump back to the full episode detail view
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { AudioPlayer, computed, signal } from "nsh";
import { sipApi } from "../api/client";
import type { EpisodeDetail } from "../types";
import { toFileUrl } from "../utils/desktopFiles";
import { onBeforeTtsStart, sipTts } from "../utils/ttsController";
import {
  activeEpisodeDetail,
  episodes,
  notify,
  openEpisodeFromCommand,
  sipSettings,
  translatedTitles,
  unifiedSettings,
  updateSipTypography,
} from "./appStore";

export const MINI_PLAYER_RATES = [1, 1.25, 1.5, 2] as const;

export interface GlobalAudioResolvingMeta {
  id: string;
  title: string;
  cover?: string | null;
}

export interface GlobalAudioEpisode {
  id: string;
  showId: string;
  title: string;
  titleZh?: string | null;
  showTitle: string;
  cover?: string | null;
  audioUrl: string;
  durationSec: number;
}

export interface EpisodeHandoff {
  episodeId: string;
  seconds: number;
  autoPlay: boolean;
}

export const globalEpisode = signal<GlobalAudioEpisode | null>(null);
export const globalAudioPlaying = signal(false);
export const globalAudioBuffering = signal(false);
export const globalAudioResolving = signal(false);
export const globalAudioResolvingMeta = signal<GlobalAudioResolvingMeta | null>(null);
export const globalAudioTime = signal(0);
export const globalAudioDuration = signal(0);
export const globalAudioRate = signal(1);
export const isGlobalEpisodeActive = computed(
  () => Boolean(globalEpisode()) || globalAudioResolving()
);

const pendingEpisodeHandoff = signal<EpisodeHandoff | null>(null);

let player: AudioPlayer | null = null;
let playSeq = 0;
let resolveSeq = 0;
let lastSavedAt = 0;
let lastSavedSec = -1;
let lastHeartbeatAt = 0;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let playAnchorSec = 0;

function stopHeartbeatTimer() {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function flushHeartbeat(keepRunning: boolean) {
  const ep = globalEpisode();
  const now = Date.now();
  if (ep && lastHeartbeatAt > 0) {
    const deltaSec = (now - lastHeartbeatAt) / 1000;
    if (deltaSec >= 2 && deltaSec <= 45) {
      void sipApi
        .recordLearningHeartbeat({
          modality: "media",
          itemId: ep.id,
          sourceId: ep.showId,
          sourceTitle: ep.showTitle,
          itemTitle: ep.title,
          seconds: deltaSec,
        })
        .catch(() => {});
    }
  }
  if (keepRunning && ep) {
    lastHeartbeatAt = now;
  } else {
    lastHeartbeatAt = 0;
  }
}

function startHeartbeatTimer() {
  stopHeartbeatTimer();
  lastHeartbeatAt = Date.now();
  heartbeatTimer = setInterval(() => {
    if (!globalAudioPlaying() || !globalEpisode()) {
      flushHeartbeat(false);
      stopHeartbeatTimer();
      return;
    }
    flushHeartbeat(true);
  }, 15_000);
}

function persistProgress(force = false, completed = false) {
  const ep = globalEpisode();
  if (!ep) return;
  const sec = Math.max(0, globalAudioTime());
  const dur = Math.max(0, globalAudioDuration() || ep.durationSec || 0);
  const now = Date.now();
  if (!force && (now - lastSavedAt < 10_000 || Math.abs(sec - lastSavedSec) < 2)) {
    return;
  }
  lastSavedAt = now;
  lastSavedSec = sec;
  void sipApi
    .setEpisodeProgress(ep.id, sec, {
      completed,
      duration: dur > 0 ? dur : undefined,
    })
    .catch(() => {});
}

function disposePlayer() {
  stopHeartbeatTimer();
  if (player) {
    try {
      player.pause();
      player.dispose();
    } catch {
      // ignore
    }
    player = null;
  }
}

function resolvePlayableAudioUrl(detail: EpisodeDetail): string | null {
  const localPath = detail.study?.audioPath?.trim();
  if (localPath) return toFileUrl(localPath);
  const remote = detail.episode.audioUrl?.trim();
  return remote ? remote : null;
}

function toGlobalEpisode(detail: EpisodeDetail, playableUrl: string): GlobalAudioEpisode {
  const ep = detail.episode;
  const show = detail.show;
  const zh = translatedTitles()[ep.id];
  const cover = ep.cover?.trim() || show?.cover?.trim() || null;
  return {
    id: ep.id,
    showId: ep.showId,
    title: ep.title,
    titleZh: zh && zh !== ep.title ? zh : null,
    showTitle: show?.title?.trim() || ep.showTitle?.trim() || "",
    cover,
    audioUrl: playableUrl,
    durationSec: ep.duration && Number.isFinite(ep.duration) ? ep.duration : 0,
  };
}

function startAudioSession(
  meta: GlobalAudioEpisode,
  startSec: number,
  rate: number,
  autoPlay: boolean,
  explicitStart = false
) {
  // Mutual exclusion with Daily Briefing / article read-aloud TTS
  sipTts.stop();

  // Persist & tear down any previous global episode cleanly
  if (globalEpisode()) {
    flushHeartbeat(false);
    persistProgress(true);
  }
  playSeq++;
  const req = playSeq;
  disposePlayer();

  const dur = meta.durationSec > 0 ? meta.durationSec : 0;
  const clampedStart = explicitStart
    ? dur > 0
      ? Math.min(Math.max(0, dur - 0.5), Math.max(0, startSec))
      : Math.max(0, startSec)
    : startSec > 0 && (!dur || startSec < dur - 5)
      ? startSec
      : 0;

  globalEpisode.set(meta);
  globalAudioRate.set(rate > 0 ? rate : 1);
  globalAudioDuration.set(dur);
  globalAudioTime.set(clampedStart);
  globalAudioPlaying.set(autoPlay);
  globalAudioBuffering.set(autoPlay);
  lastSavedAt = Date.now();
  lastSavedSec = clampedStart;
  playAnchorSec = clampedStart;

  const owner = new AudioPlayer(meta.audioUrl, {
    rate: rate > 0 ? rate : 1,
    volume: 1,
  });
  player = owner;
  if (clampedStart > 0) {
    try {
      owner.seek(clampedStart);
    } catch {
      // ignore initial seek errors before load
    }
  }

  owner.on("load", (l) => {
    if (owner !== player) return;
    if (Number.isFinite(l.duration) && l.duration > 0) {
      globalAudioDuration.set(l.duration);
    }
  });
  owner.on("buffer", (b) => {
    if (owner !== player) return;
    if (!globalAudioPlaying()) {
      globalAudioBuffering.set(false);
      if (owner.state === "playing") owner.pause();
      return;
    }
    globalAudioBuffering.set(b.buffering);
  });
  owner.on("progress", (p) => {
    if (owner !== player) return;
    if (!globalAudioPlaying()) {
      globalAudioBuffering.set(false);
      if (owner.state === "playing") owner.pause();
      return;
    }
    const prev = globalAudioTime();
    globalAudioTime.set(p.currentTime);
    if (Number.isFinite(p.duration) && p.duration > 0) {
      globalAudioDuration.set(p.duration);
    }
    if (
      Math.abs(p.currentTime - playAnchorSec) >= 0.04 ||
      p.currentTime > prev + 0.01 ||
      owner.state === "playing"
    ) {
      globalAudioBuffering.set(false);
    }
    persistProgress(false);
  });
  owner.on("end", () => {
    if (owner !== player) return;
    globalAudioBuffering.set(false);
    globalAudioPlaying.set(false);
    flushHeartbeat(false);
    stopHeartbeatTimer();
    persistProgress(true, true);
  });
  owner.on("error", (err) => {
    if (owner !== player) return;
    globalAudioBuffering.set(false);
    globalAudioPlaying.set(false);
    flushHeartbeat(false);
    stopHeartbeatTimer();
    const msg = `音频播放失败：${err.message ?? err.code}`;
    notify(msg, "error");
  });

  if (autoPlay) {
    startHeartbeatTimer();
    void owner
      .play()
      .then(() => {
        if (req !== playSeq || owner !== player) {
          if (owner === player && !globalAudioPlaying()) owner.pause();
          return;
        }
        if (!globalAudioPlaying()) {
          owner.pause();
          return;
        }
        if (owner.state === "playing" && globalAudioTime() > playAnchorSec + 0.02) {
          globalAudioBuffering.set(false);
        }
      })
      .catch((err) => {
        if (req !== playSeq || owner !== player) return;
        globalAudioBuffering.set(false);
        globalAudioPlaying.set(false);
        flushHeartbeat(false);
        stopHeartbeatTimer();
        notify(
          `音频无法播放：${String(err ?? "未知错误").replace(/^Error:\s*/i, "")}`,
          "error"
        );
      });
  }
}

function resolvePreferredRate(detail: EpisodeDetail): number {
  const showKey = detail.episode.showId || "single";
  const pref = unifiedSettings()?.subcast;
  const stored =
    sipSettings().showRates?.[showKey] ??
    (pref?.showRates as Record<string, number> | undefined)?.[showKey] ??
    pref?.playbackRate;
  const num = Number(stored);
  return Number.isFinite(num) && num >= 0.5 && num <= 2.5 ? num : 1;
}

// Single-audio-source mutual exclusion when TTS or Daily Briefing starts.
onBeforeTtsStart((ownerId) => {
  if (ownerId === "daily-briefing-audio") {
    if (isGlobalEpisodeActive()) stopGlobalEpisode();
    return;
  }
  if (globalAudioPlaying()) {
    pauseGlobalEpisode();
  }
});

export async function playEpisodeInMiniPlayer(
  episodeId: string,
  opts?: {
    startSec?: number;
    detail?: EpisodeDetail;
    autoOpenIfVideo?: boolean;
    onFallbackOpenVideo?: (detail: EpisodeDetail, seconds: number) => Promise<void> | void;
  }
) {
  const cleanId = (episodeId || "").trim();
  if (!cleanId) return;

  // Same episode already loaded: seek without reopening AudioPlayer when a timestamp is supplied.
  if (globalEpisode()?.id === cleanId && player) {
    resolveSeq++;
    globalAudioResolving.set(false);
    globalAudioResolvingMeta.set(null);
    if (typeof opts?.startSec === "number") {
      seekGlobalEpisode(opts.startSec, { autoPlay: true });
    } else {
      toggleGlobalEpisodePlay();
    }
    return;
  }

  let detail = opts?.detail ?? null;
  if (!detail && activeEpisodeDetail()?.episode.id === cleanId) {
    detail = activeEpisodeDetail();
  }

  const req = ++resolveSeq;
  if (!detail) {
    const stub = episodes().find((e) => e.id === cleanId);
    globalAudioResolvingMeta.set({
      id: cleanId,
      title: stub?.title || "",
      cover: stub?.cover ?? null,
    });
    globalAudioResolving.set(true);
    try {
      detail = await sipApi.getEpisodeDetail(cleanId);
    } catch {
      if (req === resolveSeq) {
        globalAudioResolving.set(false);
        globalAudioResolvingMeta.set(null);
        notify("未能加载该单集详情", "error");
      }
      return;
    }
    if (req !== resolveSeq) return;
    globalAudioResolving.set(false);
    globalAudioResolvingMeta.set(null);
  } else {
    globalAudioResolving.set(false);
    globalAudioResolvingMeta.set(null);
  }

  if (!detail?.episode) {
    notify("未能找到该单集", "error");
    return;
  }

  const playableUrl = resolvePlayableAudioUrl(detail);
  if (detail.episode.videoId || !playableUrl) {
    if (opts?.autoOpenIfVideo !== false) {
      const targetSec =
        typeof opts?.startSec === "number"
          ? Math.max(0, opts.startSec)
          : Math.max(0, detail.episode.progress ?? 0);
      pendingEpisodeHandoff.set({
        episodeId: detail.episode.id,
        seconds: targetSec,
        autoPlay: true,
      });
      const updatedDetail: EpisodeDetail = {
        ...detail,
        episode: { ...detail.episode, progress: targetSec },
      };
      if (opts?.onFallbackOpenVideo) {
        await opts.onFallbackOpenVideo(updatedDetail, targetSec);
      } else {
        await openEpisodeFromCommand(detail.episode.id, {
          keepReturnStack: true,
          detail: updatedDetail,
        });
      }
    }
    return;
  }

  const meta = toGlobalEpisode(detail, playableUrl);
  const explicitStart = typeof opts?.startSec === "number";
  const startSec = explicitStart
    ? opts!.startSec!
    : detail.episode.progress > 0
      ? detail.episode.progress
      : 0;
  startAudioSession(meta, startSec, resolvePreferredRate(detail), true, explicitStart);
}

export function handoffEpisodeToMiniPlayer(
  detail: EpisodeDetail,
  currentSec: number,
  durSec: number,
  playbackRate: number
) {
  if (!detail?.episode || detail.episode.videoId) return;
  const playableUrl = resolvePlayableAudioUrl(detail);
  if (!playableUrl) return;
  const meta = toGlobalEpisode(detail, playableUrl);
  if (durSec > 0 && Number.isFinite(durSec)) {
    meta.durationSec = durSec;
  }
  startAudioSession(meta, Math.max(0, currentSec), playbackRate, true);
}

export function toggleGlobalEpisodePlay() {
  const ep = globalEpisode();
  if (!ep) return;
  if (!player) {
    startAudioSession(ep, globalAudioTime(), globalAudioRate(), true);
    return;
  }
  if (globalAudioPlaying()) {
    playSeq++;
    globalAudioPlaying.set(false);
    globalAudioBuffering.set(false);
    flushHeartbeat(false);
    stopHeartbeatTimer();
    try {
      player.pause();
    } catch {
      // ignore
    }
    persistProgress(true);
    return;
  }

  sipTts.stop();
  const dur = globalAudioDuration();
  if (dur > 0 && globalAudioTime() >= dur - 0.5) {
    globalAudioTime.set(0);
    try {
      player.seek(0);
    } catch {
      // ignore
    }
  }
  const req = ++playSeq;
  playAnchorSec = globalAudioTime();
  globalAudioPlaying.set(true);
  globalAudioBuffering.set(true);
  startHeartbeatTimer();
  const owner = player;
  void owner
    .play()
    .then(() => {
      if (req !== playSeq || owner !== player) {
        if (owner === player && !globalAudioPlaying()) owner.pause();
        return;
      }
      if (!globalAudioPlaying()) {
        owner.pause();
        return;
      }
      if (owner.state === "playing" && globalAudioTime() > playAnchorSec + 0.02) {
        globalAudioBuffering.set(false);
      }
    })
    .catch((err) => {
      if (req !== playSeq || owner !== player) return;
      globalAudioBuffering.set(false);
      globalAudioPlaying.set(false);
      flushHeartbeat(false);
      stopHeartbeatTimer();
      notify(
        `音频无法播放：${String(err ?? "未知错误").replace(/^Error:\s*/i, "")}`,
        "error"
      );
    });
}

export function pauseGlobalEpisode() {
  if (!globalEpisode() || !globalAudioPlaying()) return;
  playSeq++;
  globalAudioPlaying.set(false);
  globalAudioBuffering.set(false);
  flushHeartbeat(false);
  stopHeartbeatTimer();
  try {
    player?.pause();
  } catch {
    // ignore
  }
  persistProgress(true);
}

export function seekGlobalEpisode(seconds: number, opts?: { autoPlay?: boolean }) {
  const dur = globalAudioDuration();
  const clamped = Math.max(0, dur > 0 ? Math.min(dur, seconds) : seconds);
  globalAudioTime.set(clamped);
  playAnchorSec = clamped;
  try {
    player?.seek(clamped);
  } catch {
    // ignore
  }
  persistProgress(true);
  if (opts?.autoPlay && !globalAudioPlaying()) {
    toggleGlobalEpisodePlay();
  }
}

export function skipGlobalEpisode(deltaSec: number) {
  seekGlobalEpisode(globalAudioTime() + deltaSec);
}

export function setGlobalAudioRate(nextRate: number) {
  const clamped = Number.isFinite(nextRate) ? Math.max(0.5, Math.min(2.5, nextRate)) : 1;
  globalAudioRate.set(clamped);
  if (player) {
    try {
      player.rate = clamped;
    } catch {
      // ignore
    }
  }
  const ep = globalEpisode();
  if (ep) {
    const showKey = ep.showId || "single";
    void updateSipTypography({
      showRates: { ...sipSettings().showRates, [showKey]: clamped },
    });
  }
}

export function stopGlobalEpisode(opts?: { silent?: boolean }) {
  resolveSeq++;
  if (globalEpisode() && !opts?.silent) {
    flushHeartbeat(false);
    persistProgress(true);
  } else {
    lastHeartbeatAt = 0;
  }
  playSeq++;
  disposePlayer();
  globalAudioResolving.set(false);
  globalAudioResolvingMeta.set(null);
  globalAudioPlaying.set(false);
  globalAudioBuffering.set(false);
  globalAudioTime.set(0);
  globalAudioDuration.set(0);
  globalEpisode.set(null);
}

export function consumeEpisodeHandoff(episodeId: string): EpisodeHandoff | null {
  const h = pendingEpisodeHandoff();
  if (h && h.episodeId === episodeId) {
    pendingEpisodeHandoff.set(null);
    return h;
  }
  return null;
}

export function setEpisodeHandoffForTest(handoff: EpisodeHandoff | null) {
  pendingEpisodeHandoff.set(handoff);
}

export async function openGlobalEpisodeDetail() {
  const ep = globalEpisode();
  if (!ep) return;
  const seconds = Math.max(0, globalAudioTime());
  const autoPlay = globalAudioPlaying();
  pendingEpisodeHandoff.set({
    episodeId: ep.id,
    seconds,
    autoPlay,
  });
  flushHeartbeat(false);
  persistProgress(true);
  stopGlobalEpisode({ silent: true });
  await openEpisodeFromCommand(ep.id, { keepReturnStack: true });
}
