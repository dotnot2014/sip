/**
 * [INPUT]: desktopFiles 提供本机路径或文件操作文案。depends on AudioPlayer and signal from "nsh", sipApi from ../api/client, unifiedSettings and sipSettings from ../store/appStore, ttsCatalog, and ttsText
 * [OUTPUT]: exports singleton sipTts (SipTtsController) and onBeforeTtsStart hook providing single-active-session coordination, chapter-level language detection, pronunciation normalization, sleep timer (minutes / endOfChapter), Now Playing hook, LRU audio caching, concurrent deduplication, early adaptive prefetching started when a segment is ready (1 cloud / 3 local), live rate adjustment (re-applied after each segment starts; saved rate re-read at session start until changed in-app), progress polling, paused seeking, and lossless voice audition/preview
 * [POS]: Central TTS playback controller shared by BookReaderWorkspace, DeepReader, ArticleReader, and TtsVoicePopover
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { localFilePath, toFileUrl } from "./desktopFiles";
import { AudioPlayer, signal } from "nsh";
import { sipApi } from "../api/client";
import { sipSettings, unifiedSettings } from "../store/appStore";
import {
  SYSTEM_TTS_ENGINE,
  getRecentTtsChoices,
  persistRecentTtsChoices,
  prependRecentChoice,
  resolveActiveTtsProfile,
  systemVoices,
  type TtsProfile,
} from "./ttsCatalog";
import {
  detectDocumentIsEnglish,
  normalizeSpeechPronunciation,
  rememberTtsProgress,
} from "./ttsText";

export type TtsPlaybackState = "idle" | "loading" | "playing" | "paused" | "ended" | "error";

export interface TtsItem {
  text: string;
  cfi?: string;
  page?: number;
  id?: string;
}

export interface TtsOwnerCallbacks {
  onSegment?: (item: TtsItem, index: number) => void | Promise<void>;
  onProgress?: (ratio: number) => void;
  onClearHighlight?: () => void;
  onNeedNextSection?: () => void;
  hasNextSection?: () => boolean;
}

export interface TtsNowPlayingMeta {
  title: string;
  subtitle?: string;
}

export interface TtsStartOptions {
  ownerId: string;
  items: TtsItem[];
  index?: number;
  rate?: number;
  paused?: boolean;
  profile?: TtsProfile;
  progressKey?: string;
  fingerprint?: string;
  selectionOnly?: boolean;
  nowPlaying?: TtsNowPlayingMeta;
  callbacks?: TtsOwnerCallbacks;
}

interface SavedPreviewSession {
  ownerId: string;
  items: TtsItem[];
  index: number;
  rate: number;
  profile: TtsProfile;
  wasRunning: boolean;
  progressKey?: string;
  fingerprint?: string;
  selectionOnly?: boolean;
  nowPlaying?: TtsNowPlayingMeta;
  callbacks?: TtsOwnerCallbacks;
}

const MAX_AUDIO_CACHE = 120;
const PREVIEW_OWNER_ID = "__tts_preview__";

const beforeStartListeners = new Set<(ownerId: string) => void>();

/**
 * Registers a listener invoked immediately before TTS starts or resumes audio playback.
 * Used by global media audio playback to enforce single-audio-source mutual exclusion without circular imports.
 */
export function onBeforeTtsStart(fn: (ownerId: string) => void): () => void {
  beforeStartListeners.add(fn);
  return () => {
    beforeStartListeners.delete(fn);
  };
}

function notifyBeforeTtsStart(ownerId: string): void {
  for (const fn of beforeStartListeners) {
    try {
      fn(ownerId);
    } catch {
      // ignore listener errors
    }
  }
}

function initialRate(): number {
  const fromSip = Number(sipSettings().readRate);
  if (Number.isFinite(fromSip) && fromSip >= 0.5 && fromSip <= 2) return fromSip;
  const fromSub = Number((unifiedSettings()?.subcast as Record<string, unknown> | undefined)?.ttsRate);
  if (Number.isFinite(fromSub) && fromSub >= 0.5 && fromSub <= 2) return fromSub;
  return 1.0;
}

export class SipTtsController {
  readonly ownerId = signal<string | null>(null);
  readonly state = signal<TtsPlaybackState>("idle");
  readonly items = signal<TtsItem[]>([]);
  readonly index = signal(0);
  readonly rate = signal(1.0);
  readonly error = signal<string | null>(null);
  readonly follow = signal(true);
  readonly awayFromReader = signal(false);
  readonly profile = signal<TtsProfile>(resolveActiveTtsProfile());
  readonly previewingVoice = signal<string | null>(null);
  readonly sleepMode = signal<"off" | "minutes" | "endOfChapter">("off");
  readonly sleepRemainingSec = signal<number | null>(null);

  private player: AudioPlayer | null = null;
  private generation = 0;
  private cache = new Map<string, string>();
  private pending = new Map<string, Promise<string>>();
  private callbacks: TtsOwnerCallbacks | undefined;
  private progressKey: string | undefined;
  private fingerprint: string | undefined;
  private selectionOnly = false;
  private deferred = false;
  private savedForPreview: SavedPreviewSession | null = null;
  /** 用户本次运行中手动调过语速；否则每次开播都重新读取已保存的语速（构造时设置往往尚未加载）。 */
  private rateTouched = false;
  private documentIsEnglish = false;
  private nowPlayingMeta: TtsNowPlayingMeta | undefined;
  private sleepInterval: ReturnType<typeof setInterval> | null = null;
  private progressInterval: ReturnType<typeof setInterval> | null = null;
  private lastReportedProgress = -1;
  private onSleepStopped: (() => void) | undefined;

  constructor() {
    this.rate.set(initialRate());
  }

  private cacheKey(profile: TtsProfile, text: string): string {
    return JSON.stringify([
      profile.engine,
      profile.voice,
      profile.model || "",
      profile.resource || "",
      profile.baseUrl || "",
      text,
    ]);
  }

  private setCache(key: string, fileUrl: string): void {
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, fileUrl);
    if (this.cache.size > MAX_AUDIO_CACHE) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
  }

  private stopProgressPolling(): void {
    if (this.progressInterval) {
      clearInterval(this.progressInterval);
      this.progressInterval = null;
    }
    this.lastReportedProgress = -1;
  }

  private startProgressPolling(gen: number, audio: AudioPlayer): void {
    this.stopProgressPolling();
    if (!this.callbacks?.onProgress) return;
    this.progressInterval = setInterval(() => {
      if (gen !== this.generation || this.player !== audio || this.state() !== "playing") {
        this.stopProgressPolling();
        return;
      }
      const anyAudio = audio as unknown as { currentTime?: number; duration?: number };
      const dur = Number(anyAudio.duration);
      const cur = Number(anyAudio.currentTime);
      if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(cur) || cur < 0) return;
      const ratio = Math.max(0, Math.min(1, cur / dur));
      if (Math.abs(ratio - this.lastReportedProgress) >= 0.04 || ratio === 0) {
        this.lastReportedProgress = ratio;
        this.callbacks?.onProgress?.(ratio);
      }
    }, 200);
  }

  private syncNowPlaying(state: "playing" | "paused" | "stopped"): void {
    if (this.ownerId() === PREVIEW_OWNER_ID) return;
    try {
      void sipApi
        .updateTtsNowPlaying({
          state,
          title: this.nowPlayingMeta?.title || "Sip · 细品",
          subtitle: this.nowPlayingMeta?.subtitle || "",
          index: this.index(),
          total: this.items().length,
          rate: this.rate(),
        })
        .catch(() => {});
    } catch {
      // ignore in headless test environments
    }
  }

  setSleepTimer(option: "off" | "endOfChapter" | number, onStopped?: () => void): void {
    if (this.sleepInterval) {
      clearInterval(this.sleepInterval);
      this.sleepInterval = null;
    }
    if (onStopped) this.onSleepStopped = onStopped;
    if (option === "off") {
      this.sleepMode.set("off");
      this.sleepRemainingSec.set(null);
      return;
    }
    if (option === "endOfChapter") {
      this.sleepMode.set("endOfChapter");
      this.sleepRemainingSec.set(null);
      return;
    }
    const mins = Math.max(1, Math.min(480, Math.round(Number(option) || 15)));
    this.sleepMode.set("minutes");
    this.sleepRemainingSec.set(mins * 60);
    this.sleepInterval = setInterval(() => {
      const rem = this.sleepRemainingSec();
      if (rem === null || rem <= 1) {
        this.setSleepTimer("off");
        this.stop();
        this.onSleepStopped?.();
      } else {
        this.sleepRemainingSec.set(rem - 1);
      }
    }, 1000);
  }

  private releasePlayer(): void {
    this.stopProgressPolling();
    const old = this.player;
    this.player = null;
    if (old) {
      try {
        old.pause();
        old.dispose();
      } catch {
        // ignore dispose errors
      }
    }
  }

  private pickDefaultSystemVoice(): string {
    const voices = systemVoices();
    const preferEn = this.documentIsEnglish;
    const rank = (v: { lang: string; quality: string }) => {
      const langOk = preferEn ? /^en/i.test(v.lang) : /^zh/i.test(v.lang);
      const q = v.quality === "premium" ? 0 : v.quality === "enhanced" ? 1 : 2;
      return (langOk ? 0 : 10) + q;
    };
    const sorted = [...voices].sort((a, b) => rank(a) - rank(b));
    if (sorted.length > 0 && rank(sorted[0]) < 10) {
      return sorted[0].id;
    }
    return SYSTEM_TTS_ENGINE === "macos" ? (preferEn ? "Samantha" : "Tingting") : "";
  }

  private async synthesizeOne(profile: TtsProfile, text: string): Promise<string> {
    const spokenText = normalizeSpeechPronunciation(text, {
      isEnglishDocument: this.documentIsEnglish,
    });
    const key = this.cacheKey(profile, spokenText);
    const cached = this.cache.get(key);
    if (cached) return cached;
    const inflight = this.pending.get(key);
    if (inflight) return inflight;

    const system = profile.engine === "macos" || profile.engine === "system";
    const resolvedVoice = profile.voice || (system ? this.pickDefaultSystemVoice() : "");

    const promise = sipApi
      .synthesizeBookTts({
        text: spokenText,
        engine: system ? SYSTEM_TTS_ENGINE : profile.engine,
        voice: resolvedVoice,
        // Always synthesize at 1.0x so live AudioPlayer.rate changes are instant and share cache
        rate: 1.0,
        protocol: profile.protocol,
        model: profile.model,
        baseUrl: profile.baseUrl,
        resource: profile.resource,
      })
      .catch((err) => {
        if (!system || !resolvedVoice) throw err;
        return sipApi.synthesizeBookTts({ engine: SYSTEM_TTS_ENGINE, text: spokenText, rate: 1.0 });
      })
      .then((res) => {
        const rawPath = res.filePath || res.path;
        if (!rawPath) throw new Error("没有生成音频");
        const url = toFileUrl(rawPath);
        this.setCache(key, url);
        return url;
      })
      .finally(() => {
        if (this.pending.get(key) === promise) this.pending.delete(key);
      });

    this.pending.set(key, promise);
    return promise;
  }

  /**
   * Ensures a TTS segment is synthesized and cached on disk without affecting active playback.
   * Returns the raw local filesystem path (without `file://`).
   */
  async ensureSegmentFile(profile: TtsProfile, text: string): Promise<string> {
    const url = await this.synthesizeOne(profile, text);
    return localFilePath(url);
  }

  private recordProgress(idx: number, ended = false, immediate = false): void {
    if (this.ownerId() === PREVIEW_OWNER_ID) return;
    if (!this.progressKey || !this.fingerprint || this.selectionOnly) return;
    rememberTtsProgress(this.progressKey, this.fingerprint, idx, ended, immediate);
  }

  private recordRecentVoice(prof: TtsProfile): void {
    if (this.ownerId() === PREVIEW_OWNER_ID) return;
    const { list, changed } = prependRecentChoice(getRecentTtsChoices(), prof);
    if (changed) {
      void persistRecentTtsChoices(list).catch(() => {
        // non-fatal
      });
    }
  }

  isOwner(id: string): boolean {
    return this.ownerId() === id;
  }

  start(opts: TtsStartOptions): void {
    if (opts.ownerId !== PREVIEW_OWNER_ID) {
      this.savedForPreview = null;
      this.previewingVoice.set(null);
    }
    this.generation++;
    this.releasePlayer();
    if (this.ownerId() && this.ownerId() !== opts.ownerId) {
      this.callbacks?.onClearHighlight?.();
    }

    const prof = opts.profile ?? resolveActiveTtsProfile();
    const clampedIdx = Math.max(0, Math.min(opts.index ?? 0, Math.max(0, opts.items.length - 1)));
    const nextRate =
      typeof opts.rate === "number" && opts.rate >= 0.5 && opts.rate <= 2
        ? opts.rate
        : this.rateTouched
          ? this.rate()
          : initialRate();

    this.ownerId.set(opts.ownerId);
    this.items.set(opts.items);
    this.index.set(clampedIdx);
    this.rate.set(nextRate);
    this.profile.set(prof);
    this.error.set(null);
    this.follow.set(true);
    this.awayFromReader.set(false);
    this.callbacks = opts.callbacks;
    this.progressKey = opts.progressKey;
    this.fingerprint = opts.fingerprint;
    this.selectionOnly = Boolean(opts.selectionOnly);
    this.nowPlayingMeta = opts.nowPlaying;
    this.deferred = Boolean(opts.paused);
    this.documentIsEnglish = detectDocumentIsEnglish(
      opts.items
        .slice(0, 60)
        .map((x) => x.text)
        .join(" ")
    );

    if (opts.items.length === 0) {
      this.state.set("idle");
      return;
    }

    if (opts.paused) {
      this.state.set("paused");
      const currentItem = opts.items[clampedIdx];
      if (currentItem) {
        void this.callbacks?.onSegment?.(currentItem, clampedIdx);
      }
      return;
    }

    notifyBeforeTtsStart(opts.ownerId);
    void this.playCurrent(this.generation);
  }

  private async playCurrent(gen: number): Promise<void> {
    if (gen !== this.generation) return;
    this.releasePlayer();
    this.error.set(null);
    this.deferred = false;

    const list = this.items();
    const idx = this.index();
    const item = list[idx];
    if (!item) {
      if (this.sleepMode() === "endOfChapter") {
        this.setSleepTimer("off");
        this.callbacks?.onClearHighlight?.();
        this.recordProgress(0, true, true);
        this.state.set("ended");
        this.syncNowPlaying("stopped");
        this.onSleepStopped?.();
        return;
      }
      if (this.callbacks?.hasNextSection?.() && this.follow()) {
        this.state.set("loading");
        this.callbacks.onNeedNextSection?.();
        return;
      }
      this.callbacks?.onClearHighlight?.();
      this.recordProgress(0, true, true);
      this.state.set("ended");
      this.syncNowPlaying("stopped");
      if (this.ownerId() === PREVIEW_OWNER_ID) {
        this.stopPreview();
      }
      return;
    }

    this.state.set("loading");
    const activeOwner = this.ownerId();
    if (activeOwner) notifyBeforeTtsStart(activeOwner);
    this.recordProgress(idx, false, false);
    const prof = this.profile();

    try {
      const url = await this.synthesizeOne(prof, item.text);
      if (gen !== this.generation) return;

      // Prefetch as soon as this segment is ready (not after play starts), so the next
      // segments synthesize while this one plays: 3 ahead for local models, 1 for cloud.
      if (this.ownerId() !== PREVIEW_OWNER_ID) {
        const ahead = prof.engine === "local" ? 3 : 1;
        for (let offset = 1; offset <= ahead && list[idx + offset]; offset++) {
          void this.synthesizeOne(prof, list[idx + offset].text).catch(() => {});
        }
      }

      // Pre-warm next sentence on local models at faster playback rates
      if (prof.engine === "local" && this.rate() > 1 && list[idx + 1]) {
        await this.synthesizeOne(prof, list[idx + 1].text).catch(() => {});
        if (gen !== this.generation) return;
      }

      await this.callbacks?.onSegment?.(item, idx);
      if (gen !== this.generation) return;

      const audio = new AudioPlayer(url, { rate: this.rate() });
      this.player = audio;
      audio.on("end", () => {
        if (gen !== this.generation) return;
        this.index.set(idx + 1);
        void this.playCurrent(gen);
      });
      audio.on("error", (err) => {
        if (gen !== this.generation) return;
        this.releasePlayer();
        this.state.set("error");
        this.error.set(err?.message || "音频播放失败");
      });

      if (this.state() === "paused") return;
      await audio.play();
      if (gen !== this.generation) {
        audio.dispose();
        return;
      }
      if (this.state() === "paused") {
        audio.pause();
        return;
      }

      // 部分平台在 play() 时把速率重置为 1.0，开播后再套一次当前语速。
      this.applyRate(audio);
      this.state.set("playing");
      this.syncNowPlaying("playing");
      this.startProgressPolling(gen, audio);
      this.recordRecentVoice(prof);

    } catch (e) {
      if (gen !== this.generation) return;
      this.releasePlayer();
      this.state.set("error");
      this.error.set(String(e instanceof Error ? e.message : e));
    }
  }

  /**
   * Seeks to a sentence index. Preserves paused state unless forcePlay is true.
   */
  seek(targetIndex: number, opts?: { forcePlay?: boolean }): void {
    const list = this.items();
    if (!list.length || !Number.isFinite(targetIndex)) return;
    const clamped = Math.max(0, Math.min(list.length - 1, Math.trunc(targetIndex)));
    const keepPaused = !opts?.forcePlay && this.state() === "paused";

    this.generation++;
    this.releasePlayer();
    this.index.set(clamped);
    this.error.set(null);

    if (keepPaused) {
      this.deferred = true;
      this.state.set("paused");
      this.recordProgress(clamped, false, false);
      const item = list[clamped];
      if (item) void this.callbacks?.onSegment?.(item, clamped);
    } else {
      this.deferred = false;
      void this.playCurrent(this.generation);
    }
  }

  skip(delta: number): void {
    this.seek(this.index() + delta);
  }

  playIndex(targetIndex: number): void {
    this.seek(targetIndex, { forcePlay: true });
  }

  pause(): void {
    const s = this.state();
    if (s !== "playing" && s !== "loading") return;
    this.stopProgressPolling();
    this.state.set("paused");
    this.player?.pause();
    this.syncNowPlaying("paused");
    if (s === "loading") {
      this.deferred = true;
    }
  }

  toggle(): void {
    const s = this.state();
    if (s === "ended") {
      this.playIndex(0);
      return;
    }
    if (s === "error") {
      this.playIndex(this.index());
      return;
    }
    if (s === "playing" || s === "loading") {
      this.pause();
      return;
    }
    if (s === "paused") {
      const activeOwner = this.ownerId();
      if (activeOwner) notifyBeforeTtsStart(activeOwner);
      if (this.deferred || !this.player) {
        this.deferred = false;
        void this.playCurrent(this.generation);
        return;
      }
      const gen = this.generation;
      this.state.set("playing");
      this.syncNowPlaying("playing");
      const player = this.player;
      if (player) this.startProgressPolling(gen, player);
      void player.play().then(() => {
        if (gen === this.generation) this.applyRate(player);
      }).catch((err) => {
        if (gen !== this.generation) return;
        this.state.set("error");
        this.error.set(String(err?.message || err));
      });
    }
  }

  setRate(next: number): void {
    const clamped = Math.max(0.5, Math.min(2.0, Number(next) || 1.0));
    this.rateTouched = true;
    this.rate.set(clamped);
    if (this.player) this.applyRate(this.player);
  }

  private applyRate(player: AudioPlayer): void {
    try {
      if (player.rate !== this.rate()) player.rate = this.rate();
    } catch {
      // 播放器已释放或平台不支持变速时忽略
    }
  }

  /**
   * Applies a newly selected voice/engine/model to the active session.
   * If currently auditioning a preview, restores the suspended session with the new profile
   * and resumes playback if it was running before preview.
   * Otherwise preserves paused state if currently paused.
   */
  applyProfile(nextProfile: TtsProfile): void {
    this.profile.set(nextProfile);
    if (this.ownerId() === PREVIEW_OWNER_ID) {
      this.previewingVoice.set(null);
      const saved = this.savedForPreview;
      this.savedForPreview = null;
      if (saved) {
        this.start({
          ...saved,
          profile: nextProfile,
          paused: !saved.wasRunning,
        });
      } else {
        this.stop(PREVIEW_OWNER_ID);
      }
      return;
    }
    if (this.savedForPreview) {
      this.savedForPreview.profile = nextProfile;
    }
    if (!this.ownerId()) return;
    const wasPaused = this.state() === "paused";
    const idx = this.index();
    this.generation++;
    this.releasePlayer();
    this.error.set(null);
    if (wasPaused) {
      this.deferred = true;
      this.state.set("paused");
    } else if (this.state() === "playing" || this.state() === "loading" || this.state() === "error") {
      void this.playCurrent(this.generation);
    } else {
      this.index.set(idx);
    }
  }

  setFollow(next: boolean): void {
    this.follow.set(next);
    if (next) {
      this.awayFromReader.set(false);
      const item = this.items()[this.index()];
      if (item) void this.callbacks?.onSegment?.(item, this.index());
    }
  }

  markManualScroll(): void {
    if (this.follow()) {
      this.follow.set(false);
      this.awayFromReader.set(true);
    }
  }

  /**
   * Lossless voice audition: suspends current reading session (if any), plays sample,
   * and restores the previous session in paused state when finished or stopped.
   */
  startPreview(profile: TtsProfile, sampleText = "细品慢读，不离开书页，留下一条真正有用的笔记。"): void {
    const previewKey = `${profile.engine}:${profile.voice}`;
    if (this.ownerId() === PREVIEW_OWNER_ID && this.previewingVoice() === previewKey && this.state() !== "ended") {
      this.stopPreview();
      return;
    }

    const curOwner = this.ownerId();
    if (curOwner && curOwner !== PREVIEW_OWNER_ID && !this.savedForPreview && this.items().length > 0) {
      const curState = this.state();
      this.savedForPreview = {
        ownerId: curOwner,
        items: this.items(),
        index: this.index(),
        rate: this.rate(),
        profile: this.profile(),
        wasRunning: curState === "playing" || curState === "loading",
        progressKey: this.progressKey,
        fingerprint: this.fingerprint,
        selectionOnly: this.selectionOnly,
        nowPlaying: this.nowPlayingMeta,
        callbacks: this.callbacks,
      };
    }

    this.previewingVoice.set(previewKey);
    this.start({
      ownerId: PREVIEW_OWNER_ID,
      items: [{ text: sampleText }],
      index: 0,
      rate: 1.0,
      profile,
    });
  }

  stopPreview(): void {
    this.previewingVoice.set(null);
    if (this.ownerId() !== PREVIEW_OWNER_ID) return;
    const saved = this.savedForPreview;
    this.savedForPreview = null;
    if (saved) {
      this.start({
        ...saved,
        paused: true,
      });
    } else {
      this.stop(PREVIEW_OWNER_ID);
    }
  }

  stop(expectedOwnerId?: string): void {
    if (expectedOwnerId && this.ownerId() !== expectedOwnerId) {
      if (this.savedForPreview?.ownerId === expectedOwnerId) {
        this.savedForPreview = null;
      }
      return;
    }
    this.generation++;
    this.releasePlayer();
    this.callbacks?.onClearHighlight?.();
    this.recordProgress(this.index(), this.state() === "ended", true);
    this.callbacks = undefined;
    this.progressKey = undefined;
    this.fingerprint = undefined;
    this.selectionOnly = false;
    this.nowPlayingMeta = undefined;
    this.deferred = false;
    this.savedForPreview = null;
    this.previewingVoice.set(null);
    this.ownerId.set(null);
    this.items.set([]);
    this.index.set(0);
    this.error.set(null);
    this.awayFromReader.set(false);
    this.state.set("idle");
    this.syncNowPlaying("stopped");
  }
}

export const sipTts = new SipTtsController();
