/**
 * [INPUT]: youtubeTimeline 提供双轨短句。youtubeControls 持有「🐱 双语」品牌胶囊与 Dark Glass 双页控制台。视频网站播放器、字幕响应和扩展阅读设置。
 * [OUTPUT]: 接收本机字幕并阻止旧站点字幕覆盖。维护持久极简微岛（内嵌拖动手柄、字幕图标与 AI 伴读按钮）与状态感知退出胶囊，输出带时间戳字幕上下文，并与视频倍速双向同步。
 * [POS]: 统一 YouTube、B 站和 Netflix 的字幕交互。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { fetchBilibiliCaptions, withReliableBilibiliGuard } from "./bilibiliCaptions.ts";
import { transcribePage } from "./voicePanel.ts";
import { mergeFragmentedCues, pickClozeWords } from "./captionMerger.ts";
import { formatSpeedLabel, YoutubeControls } from "./youtubeControls.ts";
import { atTime, YoutubeTracks } from "./youtubeTimeline.ts";
import type { ExtSettings } from "./types.ts";
import { sendBgMessage } from "./storage.ts";
import type {
  CaptionCue,
  TranslateEngine,
  VideoPlatform,
  VocabIndexItem,
} from "./types.ts";
import {
  extractJsonObjectAfter,
  matchVocabInText,
  parseBilibiliCaptions,
  parseTimedTextPayload,
  parseVttOrTtmlCaptions,
  pickPreferredTrack,
  stripTranscriptTimestamps,
  type PlayerTrack,
} from "./videoCaptionFormats.ts";
import { ensureYtStyles, HIDE_NATIVE_CLASS, YT_OVERLAY_ID } from "./videoSubtitleStyles.ts";
import { VideoTranscriptPanel } from "./videoTranscriptPanel.ts";
import {
  markAutoOpenedPanel,
  openTranscriptPanelSafely,
  readDomTranscriptCues,
  releaseAutoPanel,
  resetDomTranscriptState,
  selectTranscriptChipIfNeeded,
} from "./youtubeFallback.ts";

export { parseBilibiliCaptions, parseJson3Captions, parseTimedTextPayload, parseVttOrTtmlCaptions, parseXmlCaptions } from "./videoCaptionFormats.ts";

import { captureVideoFrame } from "./videoCaptionFormats.ts";
export { captureVideoFrame };

export class YouTubeSubtitlesController {
  private enabled = false;
  private active = true;
  private tracks = new YoutubeTracks();
  private controls?: YoutubeControls;
  private style?: ExtSettings["youtubeStyle"];
  private blurZh = false;
  private loopCue = false;
  private clozeMode = false;
  private playbackRate = 1;
  private moreMenuOpen = false;
  private barEl: HTMLDivElement | null = null;
  private hoverShowTimer: number | null = null;
  private hoverHideTimer: number | null = null;
  private smartMerge = true;
  private localCues = false;
  private fontScale = 1;
  private engine: TranslateEngine = "auto";
  private cues: CaptionCue[] = [];
  private activeCueIdx = -1;
  private overlay: HTMLDivElement | null = null;
  private player: HTMLElement | null = null;
  private video: HTMLVideoElement | null = null;
  private vocabMap = new Map<string, VocabIndexItem>();
  private translatingRanges = new Set<number>();
  private domZhCache = new Map<string, string>();
  private domFallbackObserver: MutationObserver | null = null;
  private domFallbackTimer: number | null = null;
  private domObservedCues: CaptionCue[] = [];
  private timer: number | null = null;
  private currentVideoKey = "";
  private usingDomFallback = false;
  private lastDomText = "";
  private pipCleanup: (() => void) | null = null;
  private reliableBiliFetch = withReliableBilibiliGuard((input, init) => fetch(input, init));
  private transcriptPanel: VideoTranscriptPanel;
  private onWordClick: (opts: {
    word: string;
    sentence: string;
    sentenceZh?: string;
    rect: DOMRect;
    timestampSec: number;
    videoTitle: string;
    sourceUrl: string;
    platform: VideoPlatform;
    thumbnail?: string;
  }) => void;
  private onClipPage?: () => void;
  private onOpenCompanion?: () => void;
  private onAskCue?: (payload: { quote: string; translation?: string; sourceUrl: string }) => void;

  constructor(
    onWordClick: YouTubeSubtitlesController["onWordClick"],
    onClipPage?: () => void,
    onOpenCompanion?: () => void,
    onAskCue?: (payload: { quote: string; translation?: string; sourceUrl: string }) => void,
  ) {
    this.onWordClick = onWordClick;
    this.onClipPage = onClipPage;
    this.onOpenCompanion = onOpenCompanion;
    this.onAskCue = onAskCue;

    this.transcriptPanel = new VideoTranscriptPanel({
      onSeek: (sec) => {
        if (this.video) {
          this.video.currentTime = Math.max(0, sec + 0.02);
          this.tick();
        }
      },
      onWordClick: (word, cue, rect) => {
        this.video?.pause();
        const platform = this.getPlatform() ?? "youtube";
        this.onWordClick({
          word,
          sentence: cue.text,
          sentenceZh: cue.zh,
          rect,
          timestampSec: cue.start,
          videoTitle: this.cleanTitle(),
          sourceUrl: this.buildSourceUrl(cue.start),
          platform,
          thumbnail: captureVideoFrame(this.video),
        });
      },
      onOpenCompanion: onOpenCompanion ? () => this.openCompanionFromSubtitles() : undefined,
      onAskCue: onAskCue
        ? (cue) => {
            this.video?.pause();
            const s = Math.max(0, Math.floor(cue.start));
            const mm = String(Math.floor(s / 60)).padStart(2, "0");
            const ss = String(s % 60).padStart(2, "0");
            this.onAskCue?.({
              quote: `[${mm}:${ss}] ${cue.text}`,
              translation: cue.zh,
              sourceUrl: this.buildSourceUrl(cue.start),
            });
          }
        : undefined,
      onClose: () => {
        if (this.activeCueIdx >= 0 && this.cues[this.activeCueIdx]) {
          this.renderCue(this.cues[this.activeCueIdx]);
        }
      },
    });


    window.addEventListener("message", (ev) => {
      if (ev.source !== window || ev.data?.source !== "sip-yt-hook") return;
      if (!this.isSupportedVideoPage()) return;

      if (ev.data.type === "TIMEDTEXT" && typeof ev.data.body === "string") {
        if (!this.isYouTubeWatch() || this.localCues) return;
        if (this.currentVideoKey !== "youtube:" + this.getVideoId()) {
          if (this.enabled) this.refreshPage();
          else this.currentVideoKey = "youtube:" + this.getVideoId();
        }
        this.receiveTrack(ev.data.url, parseTimedTextPayload(ev.data.body));
      } else if (ev.data.type === "BILI_SUBTITLE" && typeof ev.data.body === "string") {
        this.applyParsedCues(parseBilibiliCaptions(ev.data.body));
      } else if (ev.data.type === "NETFLIX_SUBTITLE" && typeof ev.data.body === "string") {
        this.applyParsedCues(parseVttOrTtmlCaptions(ev.data.body));
      } else if (ev.data.type === "TRACKS" && Array.isArray(ev.data.tracks)) {
        if (this.cues.length > 0) return;
        const vid = this.getVideoId();
        if (ev.data.videoId && vid && ev.data.videoId !== vid) return;
        const track = pickPreferredTrack(ev.data.tracks as PlayerTrack[]);
        if (track?.baseUrl) {
          void this.fetchTrackUrl(track.baseUrl);
        }
      }
    });

    window.addEventListener("yt-navigate-finish", () => {
      this.refreshPage();
    });

    document.addEventListener("keydown", (ev) => {
      if (!this.enabled || !this.isSupportedVideoPage() || this.cues.length === 0) return;
      const target = ev.target as HTMLElement | null;
      if (target && /INPUT|TEXTAREA|SELECT/.test(target.tagName)) return;
      if (target?.isContentEditable) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

      if (ev.key === "[") {
        ev.preventDefault();
        this.jumpCue(-1);
      } else if (ev.key === "]") {
        ev.preventDefault();
        this.jumpCue(1);
      } else if (ev.key === "r" || ev.key === "R") {
        this.loopCue = !this.loopCue;
        this.syncControlsLearning();
        this.refreshActiveCue();
      } else if (ev.key === "t" || ev.key === "T") {
        this.toggleTranscriptPanel();
      }
    });
  }

  refreshPage() {
    if (this.active && (this.enabled || this.isYouTubeWatch())) void this.attachForCurrentPage();
    else this.detach();
  }

  private receiveTrack(url: string, rows: CaptionCue[]) {
    if (this.localCues || !this.isYouTubeWatch()) return;
    if (this.tracks.receive(url, this.getVideoId(), rows)) {
      this.applyParsedCues(this.tracks.timeline(this.smartMerge));
    }
  }

  transcribe(): void {
    const key=this.getVideoId();
    transcribePage(rows=>{
      if (!this.isSupportedVideoPage() || this.getVideoId()!==key) return;
      this.enabled=true;
      void this.attachForCurrentPage();
      if(!this.video) return;
      this.localCues=true;
      this.applyParsedCues(rows,true);
    });
  }

  private applyParsedCues(parsed: CaptionCue[], local = false): void {
    if (this.localCues && !local) return;
    if (parsed.length === 0) return;
    this.stopDomFallback();
    this.cues = !local && !this.isYouTubeWatch() && this.smartMerge ? mergeFragmentedCues(parsed) : parsed;
    if (!this.enabled) return;
    this.clearCue();
    this.translatingRanges.clear();
    this.activeCueIdx = -1;
    this.ensureOverlayMounted();
    this.transcriptPanel.setData(this.cues, this.vocabMap);
    this.tick();
    if (this.activeCueIdx < 0) this.ensureTranslatedWindow(0);
  }

  private syncControlsLearning(): void {
    this.controls?.syncLearning({
      blurZh: this.blurZh,
      clozeMode: this.clozeMode,
      loopCue: this.loopCue,
      transcriptOpen: this.transcriptPanel.isOpen(),
      playbackRate: this.playbackRate,
      localCues: this.localCues,
    });
  }

  private setPlaybackRate(rate: number): void {
    const clean = Math.min(3, Math.max(0.25, Math.round(rate * 20) / 20));
    this.playbackRate = clean;
    if (this.video && Math.abs(this.video.playbackRate - clean) > 0.001) {
      this.video.playbackRate = clean;
    }
    this.syncControlsLearning();
    this.refreshBar();
  }

  private refreshActiveCue(): void {
    if (this.activeCueIdx >= 0 && this.cues[this.activeCueIdx]) {
      this.renderCue(this.cues[this.activeCueIdx]);
    } else {
      this.refreshBar();
    }
  }

  toggleTranscriptPanel(): boolean {
    const open = this.transcriptPanel.toggle();
    if (open) {
      this.transcriptPanel.setData(this.cues, this.vocabMap);
      this.transcriptPanel.setActiveIndex(this.activeCueIdx);
      if (this.cues.length > 0) this.ensureTranslatedWindow(Math.max(0, this.activeCueIdx));
    }
    this.syncControlsLearning();
    this.refreshActiveCue();
    return open;
  }

  private openCompanionFromSubtitles(): void {
    if (this.transcriptPanel.isOpen()) {
      this.transcriptPanel.close();
    }
    this.onOpenCompanion?.();
  }

  getTranscriptText(): string {
    if (this.cues.length === 0 && this.isYouTubeWatch()) {
      const domRows = readDomTranscriptCues(document);
      if (domRows.length > 0) this.cues = domRows;
    }
    const list = this.cues.length > 0 ? this.cues : this.domObservedCues;
    return list
      .map((c) => {
        const s = Math.max(0, Math.floor(c.start));
        const mm = String(Math.floor(s / 60)).padStart(2, "0");
        const ss = String(s % 60).padStart(2, "0");
        return `[${mm}:${ss}] ${c.text}`;
      })
      .join("\n")
      .slice(0, 24000);
  }

  async ensureTranscriptText(): Promise<string> {
    const existing = this.getTranscriptText();
    if (existing.trim()) return existing;
    const platform = this.getPlatform();
    if (!platform) return "";
    const key = `${platform}:${this.getVideoId()}`;
    if (platform === "youtube") {
      const vid = this.getVideoId();
      if (vid) {
        window.postMessage({ source: "sip-yt-content", type: "REQUEST_PLAYER_TRACKS" }, "*");
        const htmlCues = await Promise.race([
          this.loadCaptionTrackFromHtml(vid),
          new Promise<CaptionCue[]>((resolve) => window.setTimeout(() => resolve([]), 1500)),
        ]);
        if (htmlCues.length > 0 && this.cues.length === 0 && `${this.getPlatform()}:${this.getVideoId()}` === key) {
          this.receiveTrack("", htmlCues);
        }
      }
      if (this.cues.length === 0) {
        const domRows = readDomTranscriptCues(document);
        if (domRows.length > 0) {
          this.cues = domRows;
        } else if (openTranscriptPanelSafely(document)) {
          markAutoOpenedPanel(document, true);
          await new Promise<void>((resolve) => window.setTimeout(resolve, 700));
          selectTranscriptChipIfNeeded(document);
          const loaded = readDomTranscriptCues(document);
          if (loaded.length > 0 && `${this.getPlatform()}:${this.getVideoId()}` === key) {
            this.cues = loaded;
          }
          releaseAutoPanel(document);
        }
      }
    } else if (platform === "bilibili") {
      const bvid = this.getVideoId();
      const pageNum = Math.max(1, Number(new URLSearchParams(location.search).get("p")) || 1);
      if (/^BV[0-9A-Za-z]+$/i.test(bvid)) {
        const res = await fetchBilibiliCaptions(
          bvid,
          pageNum,
          async (url, withCreds) => {
            const resp = await this.reliableBiliFetch(url, { credentials: withCreds ? "include" : "omit" });
            return await resp.json();
          },
        ).catch(() => ({ cues: [] as CaptionCue[] }));
        if (res.cues.length > 0 && this.cues.length === 0 && `${this.getPlatform()}:${this.getVideoId()}` === key) {
          this.cues = this.smartMerge ? mergeFragmentedCues(res.cues) : res.cues;
        }
      }
    }
    return this.getTranscriptText();
  }

  getVocabHitCount(): number {
    const clean = stripTranscriptTimestamps(this.getTranscriptText());
    if (!clean || this.vocabMap.size === 0) return 0;
    return matchVocabInText(clean, this.vocabMap.values()).length;
  }

  setVocabMap(map: Map<string, VocabIndexItem>): void {
    this.vocabMap = map;
    this.transcriptPanel.setData(this.cues, this.vocabMap);
    if (this.activeCueIdx >= 0 && this.cues[this.activeCueIdx]) {
      this.renderCue(this.cues[this.activeCueIdx]);
    }
  }

  setOptions(opts: {
    active?: boolean; enabled?: boolean; blurZh?: boolean; style?: ExtSettings["youtubeStyle"];
    fontScale?: number; engine?: TranslateEngine; smartMergeCaptions?: boolean;
  }): void {
    const oldMerge=this.smartMerge, oldEnabled=this.enabled, oldEngine=this.engine;
    this.active=opts.active ?? this.active;
    this.enabled=opts.enabled ?? this.enabled;
    this.blurZh=opts.blurZh ?? this.blurZh;
    this.smartMerge=opts.smartMergeCaptions ?? this.smartMerge;
    this.engine=opts.engine ?? this.engine;
    if ("style" in opts) this.style=opts.style;
    if (opts.fontScale!==undefined) this.fontScale=Math.min(1.6,Math.max(.75,opts.fontScale));
    if (oldEnabled!==this.enabled && this.controls) {
      this.currentVideoKey="";
    }
    this.refreshPage();
    this.controls?.update(this.style,this.fontScale,this.enabled);
    this.overlay?.style.setProperty("--sip-yt-scale",String(this.fontScale));
    if (this.enabled && !this.localCues && this.tracks.original.length && (oldMerge!==this.smartMerge || oldEngine!==this.engine)) {
      this.applyParsedCues(this.tracks.timeline(this.smartMerge));
    }
    this.overlay?.querySelector(".sip-yt-zh")?.classList.toggle("blurred",this.blurZh);
  }

  getPlatform(): VideoPlatform | null {
    const host = location.hostname;
    if (host.includes("youtube.com") && location.pathname === "/watch") return "youtube";
    if (host.includes("bilibili.com") && location.pathname.startsWith("/video/")) return "bilibili";
    if (host.includes("netflix.com") && location.pathname.startsWith("/watch/")) return "netflix";
    return null;
  }

  isYouTubeWatch(): boolean {
    return this.getPlatform() === "youtube";
  }

  isSupportedVideoPage(): boolean {
    return this.getPlatform() !== null;
  }

  private getVideoId(): string {
    const platform = this.getPlatform();
    if (platform === "youtube") return new URLSearchParams(location.search).get("v") ?? "";
    if (platform === "bilibili") return location.pathname.split("/").filter(Boolean)[1] ?? "";
    if (platform === "netflix") return location.pathname.split("/").filter(Boolean)[1] ?? "";
    return "";
  }

  private cleanTitle(): string {
    return document.title
      .replace(/\s*-\s*YouTube$/i, "")
      .replace(/_哔哩哔哩_bilibili$/i, "")
      .trim();
  }

  private buildSourceUrl(sec: number): string {
    const platform = this.getPlatform();
    const s = Math.max(0, Math.floor(sec));
    if (platform === "youtube") {
      return `https://www.youtube.com/watch?v=${this.getVideoId()}&t=${s}s`;
    }
    const base = location.href.split("#")[0];
    if (platform === "bilibili") {
      const sep = base.includes("?") ? "&" : "?";
      return `${base}${sep}t=${s}`;
    }
    return base;
  }

  private ensureOverlayMounted(): boolean {
    const platform = this.getPlatform();
    let player: HTMLElement | null = null;
    let video: HTMLVideoElement | null = null;
    if (platform === "youtube") {
      player = document.getElementById("movie_player");
      video = player?.querySelector<HTMLVideoElement>("video.html5-main-video") ?? null;
    } else if (platform === "bilibili") {
      player = document.querySelector<HTMLElement>(".bpx-player-video-area");
      video = player?.querySelector<HTMLVideoElement>("video") ?? null;
    } else if (platform === "netflix") {
      player = document.querySelector<HTMLElement>(".watch-video--player-view") ??
        document.querySelector<HTMLVideoElement>("video")?.parentElement ?? null;
      video = document.querySelector<HTMLVideoElement>("video");
    }
    if (!player || !video) return false;
    if (getComputedStyle(player).position === "static") {
      player.style.position = "relative";
    }
    this.player = player;
    this.video = video;
    ensureYtStyles();
    if (!this.overlay || !this.overlay.isConnected) {
      const overlay = document.createElement("div");
      overlay.id = YT_OVERLAY_ID;
      overlay.className = "sip-ext-root";
      overlay.style.setProperty("--sip-yt-scale", String(this.fontScale));
      player.appendChild(overlay);
      this.overlay = overlay;
      if(platform==="youtube") {
        overlay.classList.add("sip-yt-stage");
        this.controls?.dispose();
        this.controls = new YoutubeControls(player, overlay, {
          onToggleBlur: () => {
            this.blurZh = !this.blurZh;
            this.syncControlsLearning();
            this.refreshActiveCue();
            void sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { youtubeBlurZh: this.blurZh } }).catch(() => {});
          },
          onToggleCloze: () => {
            this.clozeMode = !this.clozeMode;
            this.syncControlsLearning();
            this.refreshActiveCue();
          },
          onToggleLoop: () => {
            this.loopCue = !this.loopCue;
            this.syncControlsLearning();
            this.refreshBar();
          },
          onToggleTranscript: () => {
            this.toggleTranscriptPanel();
          },
          onSetSpeed: (rate) => {
            this.setPlaybackRate(rate);
          },
          onTranscribe: () => this.transcribe(),
          onClip: () => this.onClipPage?.(),
        });
        this.playbackRate = Math.min(3, Math.max(0.25, video.playbackRate || 1));
        this.syncControlsLearning();
        this.controls.update(this.style, this.fontScale, this.enabled);
      }
    }
    return true;
  }

  async attachForCurrentPage(): Promise<void> {
    const platform = this.getPlatform();
    if (!platform) {
      this.detach();
      return;
    }
    const key = `${platform}:${this.getVideoId()}`;
    if (!this.getVideoId()) {this.detach(); return;}
    if (key===this.currentVideoKey && this.overlay?.isConnected && this.video?.isConnected) return;
    this.detach();
    this.currentVideoKey = key;
    if (!this.ensureOverlayMounted()) {
      window.setTimeout(() => {
        if (this.active && this.currentVideoKey === key) this.refreshPage();
      }, 600);
      return;
    }

    if (!this.enabled) return;
    // 优先读取播放器正在使用的字幕轨。
    window.postMessage({ source: "sip-yt-content", type: "REQUEST_PLAYER_TRACKS" }, "*");

    if (platform === "youtube") {
      const vid = this.getVideoId();
      resetDomTranscriptState();
      window.setTimeout(async () => {
        if (!this.enabled || this.currentVideoKey !== key || this.cues.length > 0) return;
        const htmlCues = await this.loadCaptionTrackFromHtml(vid);
        if (htmlCues.length > 0 && this.currentVideoKey === key && this.cues.length === 0) {
          this.receiveTrack("",htmlCues);
        }
      }, 500);
      // 兜底：若 timedtext 失败，尝试读取或安全展开 YouTube 自渲染转写面板
      window.setTimeout(() => {
        if (!this.enabled || this.currentVideoKey !== key || this.cues.length > 0) return;
        const existing = readDomTranscriptCues(document);
        if (existing.length > 0) {
          this.receiveTrack("",existing);
          return;
        }
        if (openTranscriptPanelSafely(document)) {
          markAutoOpenedPanel(document, true);
          window.setTimeout(() => {
            if (!this.enabled || this.currentVideoKey !== key || this.cues.length > 0) return;
            selectTranscriptChipIfNeeded(document);
            const loaded = readDomTranscriptCues(document);
            if (loaded.length > 0) this.receiveTrack("",loaded);
            releaseAutoPanel(document);
          }, 900);
        }
      }, 1900);
    } else if (platform === "bilibili") {
      const bvid = this.getVideoId();
      const pageNum = Math.max(1, Number(new URLSearchParams(location.search).get("p")) || 1);
      if (/^BV[0-9A-Za-z]+$/i.test(bvid)) {
        void fetchBilibiliCaptions(
          bvid,
          pageNum,
          async (url, withCreds) => {
            const res = await this.reliableBiliFetch(url, { credentials: withCreds ? "include" : "omit" });
            return await res.json();
          },
        )
          .then((res) => {
            if (res.cues.length > 0 && this.currentVideoKey === key && this.cues.length === 0) {
              this.applyParsedCues(res.cues);
            }
          })
          .catch(() => {});
      }
    }


    if (this.video && !this.pipCleanup) {
      const videoEl = this.video;
      const onEnterPip = () => {
        if (this.overlay) this.overlay.style.opacity = "0";
      };
      const onLeavePip = () => {
        if (this.overlay) this.overlay.style.opacity = "";
      };
      const seek = () => this.tick();
      const onRate = () => {
        const next = Math.round((videoEl.playbackRate || 1) * 100) / 100;
        if (Math.abs(next - this.playbackRate) > 0.001) {
          this.playbackRate = next;
          this.syncControlsLearning();
          this.refreshBar();
        }
      };
      videoEl.addEventListener("seeked", seek);
      videoEl.addEventListener("ratechange", onRate);
      videoEl.addEventListener("enterpictureinpicture", onEnterPip);
      videoEl.addEventListener("leavepictureinpicture", onLeavePip);
      this.pipCleanup = () => {
        videoEl.removeEventListener("seeked", seek);
        videoEl.removeEventListener("ratechange", onRate);
        videoEl.removeEventListener("enterpictureinpicture", onEnterPip);
        videoEl.removeEventListener("leavepictureinpicture", onLeavePip);
      };
    }

    this.domFallbackTimer = window.setTimeout(() => {
      this.domFallbackTimer = null;
      if (this.enabled && this.currentVideoKey === key && this.cues.length === 0) {
        this.startDomFallback();
      }
    }, 2800);

    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = window.setInterval(() => {
      if (!this.video?.isConnected || !this.overlay?.isConnected) this.refreshPage();
      else this.tick();
    }, 120);
  }

  detach(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    if (this.domFallbackTimer !== null) {
      window.clearTimeout(this.domFallbackTimer);
      this.domFallbackTimer = null;
    }
    this.pipCleanup?.();
    this.pipCleanup = null;
    this.stopDomFallback();
    this.transcriptPanel.close();
    this.player?.classList.remove(HIDE_NATIVE_CLASS);
    this.controls?.dispose();
    this.controls = undefined;
    this.barEl?.remove();
    this.barEl = null;
    this.clearHoverTimers();
    this.moreMenuOpen = false;
    this.tracks=new YoutubeTracks();
    this.overlay?.remove();
    this.overlay = null;
    this.player = null;
    this.video = null;
    this.cues = [];
    this.domObservedCues = [];
    this.localCues = this.loopCue = false;
    this.activeCueIdx = -1;
    this.translatingRanges.clear();
    this.lastDomText = "";
    this.currentVideoKey = "";
  }

  private async fetchTrackUrl(baseUrl: string): Promise<void> {
    try {
      const key = this.currentVideoKey;
      const url = baseUrl.includes("fmt=") ? baseUrl : `${baseUrl}&fmt=json3`;
      const body = await fetch(url, { credentials: "include" }).then((r) => r.text());
      const cues = parseTimedTextPayload(body);
      if (key === this.currentVideoKey && cues.length > 0 && this.cues.length === 0) {
        this.receiveTrack(url,cues);
      }
    } catch {
      // Fall through to Tier 3 DOM fallback
    }
  }

  private async loadCaptionTrackFromHtml(videoId: string): Promise<CaptionCue[]> {
    try {
      const html = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
        credentials: "include",
      }).then((r) => r.text());
      const jsonText = extractJsonObjectAfter(html, "ytInitialPlayerResponse");
      if (!jsonText) return [];
      const parsed = JSON.parse(jsonText) as {
        captions?: {
          playerCaptionsTracklistRenderer?: {
            captionTracks?: PlayerTrack[];
          };
        };
      };
      const track = pickPreferredTrack(
        parsed?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [],
      );
      if (!track?.baseUrl) return [];
      const url = track.baseUrl.includes("fmt=") ? track.baseUrl : `${track.baseUrl}&fmt=json3`;
      const body = await fetch(url, { credentials: "include" }).then((r) => r.text());
      return parseTimedTextPayload(body);
    } catch {
      return [];
    }
  }

  private startDomFallback(): void {
    if (this.domFallbackObserver || !this.player) return;
    this.usingDomFallback = true;
    const selector =
      this.getPlatform() === "bilibili"
        ? ".bpx-player-subtitle-panel-text"
        : this.getPlatform() === "netflix"
          ? ".player-timedtext-text-container"
          : ".ytp-caption-segment";

    const readNative = () => {
      if (!this.usingDomFallback || !this.player || !this.video) return;
      const segs = Array.from(this.player.querySelectorAll<HTMLElement>(selector));
      const raw = segs.map((s) => s.textContent ?? "").join(" ").replace(/\s+/g," ").trim();
      const text = this.isYouTubeWatch() && raw.length>62 ? raw.slice(-62).replace(/^\S+\s/,"") : raw;
      if (text === this.lastDomText) return;
      if (!text) { this.lastDomText=""; this.clearCue(); return; }
      this.lastDomText = text;
      const cue: CaptionCue = {
        start: this.video.currentTime,
        end: this.video.currentTime + 4,
        text,
        zh: this.domZhCache.get(text),
      };
      if (this.domObservedCues[this.domObservedCues.length - 1]?.text !== text) {
        this.domObservedCues.push(cue);
        if (this.domObservedCues.length > 600) this.domObservedCues.shift();
      }
      this.player.classList.add(HIDE_NATIVE_CLASS);
      this.renderCue(cue);
      if (!cue.zh) {
        void sendBgMessage<{ ok?: boolean; translations?: string[] }>({
          type: "SIP_TRANSLATE_BATCH",
          texts: [text],
          target: "zh-CN",
          engine: this.engine,
          title: this.cleanTitle(),
        })
          .then((res) => {
            const tr = res?.translations?.[0] ?? "";
            if (res?.ok && tr) {
              this.domZhCache.set(text, tr);
              if (this.usingDomFallback && this.lastDomText === text) {
                this.renderCue({ ...cue, zh: tr });
              }
            }
          })
          .catch(() => {});
      }
    };
    this.domFallbackObserver = new MutationObserver(readNative);
    this.domFallbackObserver.observe(this.player, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    readNative();
  }

  private stopDomFallback(): void {
    this.usingDomFallback = false;
    this.domFallbackObserver?.disconnect();
    this.domFallbackObserver = null;
  }

  private jumpCue(delta: -1 | 1): void {
    if (!this.video || this.cues.length === 0) return;
    const base = this.activeCueIdx >= 0 ? this.activeCueIdx : 0;
    const nextIdx = Math.min(this.cues.length - 1, Math.max(0, base + delta));
    const target = this.cues[nextIdx];
    if (target) {
      this.video.currentTime = Math.max(0, target.start + 0.02);
      this.activeCueIdx = nextIdx;
      this.transcriptPanel.setActiveIndex(nextIdx);
      this.ensureTranslatedWindow(nextIdx);
      this.renderCue(target);
    }
  }

  private clearHoverTimers(): void {
    if (this.hoverShowTimer !== null) {
      window.clearTimeout(this.hoverShowTimer);
      this.hoverShowTimer = null;
    }
    if (this.hoverHideTimer !== null) {
      window.clearTimeout(this.hoverHideTimer);
      this.hoverHideTimer = null;
    }
  }

  private scheduleBarShow = (): void => {
    if (!this.overlay) return;
    if (this.hoverHideTimer !== null) {
      window.clearTimeout(this.hoverHideTimer);
      this.hoverHideTimer = null;
    }
    if (this.overlay.classList.contains("bar-open")) return;
    if (this.hoverShowTimer !== null) return;
    this.hoverShowTimer = window.setTimeout(() => {
      this.hoverShowTimer = null;
      this.overlay?.classList.add("bar-open");
    }, 110);
  };

  private scheduleBarHide = (): void => {
    if (!this.overlay) return;
    if (this.hoverShowTimer !== null) {
      window.clearTimeout(this.hoverShowTimer);
      this.hoverShowTimer = null;
    }
    if (this.hoverHideTimer !== null) window.clearTimeout(this.hoverHideTimer);
    this.hoverHideTimer = window.setTimeout(() => {
      this.hoverHideTimer = null;
      this.overlay?.classList.remove("bar-open");
    }, 380);
  };

  private clearCue() {
    this.overlay?.querySelectorAll(".sip-yt-box").forEach((el) => el.remove());
    if (this.barEl) this.barEl.hidden = true;
    this.clearHoverTimers();
    this.overlay?.classList.remove("bar-open");
    this.player?.classList.remove(HIDE_NATIVE_CLASS);
  }

  private ensureBar(): HTMLDivElement | null {
    if (!this.overlay) return null;
    if (this.barEl && this.barEl.isConnected) return this.barEl;
    const bar = document.createElement("div");
    bar.className = "sip-yt-bar";
    bar.addEventListener("pointerenter", this.scheduleBarShow);
    bar.addEventListener("pointerleave", this.scheduleBarHide);
    this.overlay.appendChild(bar);
    this.barEl = bar;
    return bar;
  }

  private refreshBar(): void {
    const bar = this.ensureBar();
    if (!bar) return;
    const pinned =
      this.loopCue ||
      this.clozeMode ||
      this.blurZh ||
      Math.abs(this.playbackRate - 1) > 0.001 ||
      this.transcriptPanel.isOpen() ||
      this.moreMenuOpen;
    bar.className = pinned ? "sip-yt-bar pinned" : "sip-yt-bar";
    bar.hidden = !this.overlay?.querySelector(".sip-yt-box");

    // 保留持久拖动手柄节点，避免字幕换句时中断 Pointer Capture
    const grip = this.controls?.gripElement ?? null;
    const prevGripParent = grip?.parentElement;
    Array.from(bar.children).forEach((child) => {
      if (child !== grip) child.remove();
    });

    const mkIconBtn = (
      svg: string,
      label: string,
      tip: string,
      active: boolean,
      onClick: () => void,
    ) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = active ? "sip-yt-btn icon-only active" : "sip-yt-btn icon-only";
      btn.setAttribute("aria-label", label);
      btn.setAttribute("data-tip", tip);
      btn.setAttribute("aria-pressed", String(active));
      btn.innerHTML = svg;
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (ev.isTrusted) onClick();
      });
      return btn;
    };

    const mkActivePill = (text: string, label: string, onClick: () => void) => {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "sip-yt-pill-active";
      pill.setAttribute("aria-label", label);
      pill.textContent = text;
      pill.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (ev.isTrusted) onClick();
      });
      return pill;
    };

    const mkSep = () => {
      const sep = document.createElement("span");
      sep.className = "sip-yt-sep";
      sep.setAttribute("aria-hidden", "true");
      return sep;
    };

    const iconPrev = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>`;
    const iconLoop = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>`;
    const iconNext = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>`;
    const iconSubtitles = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="14" x="3" y="5" rx="2" ry="2"/><path d="M7 15h4M15 15h2M7 11h2M13 11h4"/></svg>`;
    const iconFeather = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><line x1="16" y1="8" x2="2" y2="22"/><line x1="17.5" y1="15" x2="9" y2="15"/></svg>`;
    const iconMore = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>`;

    if (grip) {
      if (prevGripParent !== bar) bar.prepend(grip);
      bar.appendChild(mkSep());
    }

    if (this.cues.length > 0) {
      bar.appendChild(mkIconBtn(iconPrev, "上一句", "上一句 [", false, () => this.jumpCue(-1)));
      bar.appendChild(
        mkIconBtn(iconLoop, this.loopCue ? "退出单句循环" : "单句循环", "单句循环 R", this.loopCue, () => {
          this.loopCue = !this.loopCue;
          this.syncControlsLearning();
          this.refreshBar();
        }),
      );
      bar.appendChild(mkIconBtn(iconNext, "下一句", "下一句 ]", false, () => this.jumpCue(1)));
      bar.appendChild(mkSep());
      bar.appendChild(
        mkIconBtn(
          iconSubtitles,
          this.transcriptPanel.isOpen() ? "收起字幕栏" : "字幕栏",
          "字幕栏 T",
          this.transcriptPanel.isOpen(),
          () => this.toggleTranscriptPanel(),
        ),
      );
    }

    if (this.onOpenCompanion) {
      const aiBtn = mkIconBtn(iconFeather, "AI 伴读", "AI 伴读", false, () => this.openCompanionFromSubtitles());
      aiBtn.classList.add("sip-yt-ai-btn");
      bar.appendChild(aiBtn);
    }

    // 状态感知：仅在对应精学/倍速模式开启时轻量浮现退出胶囊
    if (Math.abs(this.playbackRate - 1) > 0.001) {
      bar.appendChild(
        mkActivePill(formatSpeedLabel(this.playbackRate), "恢复 1.0 倍速", () => this.setPlaybackRate(1)),
      );
    }
    if (this.clozeMode) {
      bar.appendChild(
        mkActivePill("听写 ×", "退出挖空听写", () => {
          this.clozeMode = false;
          this.syncControlsLearning();
          this.refreshActiveCue();
        }),
      );
    }
    if (this.blurZh) {
      bar.appendChild(
        mkActivePill("模糊 ×", "显示中文", () => {
          this.blurZh = false;
          this.syncControlsLearning();
          this.refreshActiveCue();
          void sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { youtubeBlurZh: false } }).catch(() => {});
        }),
      );
    }

    // B 站 / Netflix 无 YouTube 控制栏按钮时提供紧凑 ··· 兜底菜单
    if (!this.controls) {
      bar.appendChild(
        mkIconBtn(iconMore, "更多字幕选项", "更多", this.moreMenuOpen, () => {
          this.moreMenuOpen = !this.moreMenuOpen;
          this.refreshBar();
        }),
      );
      if (this.moreMenuOpen) {
        const menu = document.createElement("div");
        menu.className = "sip-yt-more-menu";
        menu.setAttribute("role", "menu");
        const addItem = (label: string, active: boolean, onClick: () => void) => {
          const b = document.createElement("button");
          b.type = "button";
          if (active) b.className = "active";
          b.textContent = label;
          b.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (ev.isTrusted) onClick();
          });
          menu.appendChild(b);
        };
        const speeds = document.createElement("div");
        speeds.className = "sip-yt-more-row";
        for (const r of [0.75, 1, 1.25, 1.5]) {
          const sb = document.createElement("button");
          sb.type = "button";
          sb.textContent = r === 1 ? "1.0×" : `${r}×`;
          if (Math.abs(this.playbackRate - r) < 0.001) sb.className = "active";
          sb.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (ev.isTrusted) this.setPlaybackRate(r);
          });
          speeds.appendChild(sb);
        }
        menu.appendChild(speeds);
        addItem(this.blurZh ? "显示中文" : "模糊中文", this.blurZh, () => {
          this.blurZh = !this.blurZh;
          this.moreMenuOpen = false;
          this.refreshActiveCue();
        });
        addItem(this.clozeMode ? "退出听写" : "挖空听写", this.clozeMode, () => {
          this.clozeMode = !this.clozeMode;
          this.moreMenuOpen = false;
          this.refreshActiveCue();
        });
        const scaleRow = document.createElement("div");
        scaleRow.className = "sip-yt-more-row";
        for (const step of [-0.1, 0.1]) {
          const ab = document.createElement("button");
          ab.type = "button";
          ab.textContent = step > 0 ? "A+" : "A−";
          ab.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (ev.isTrusted) this.setOptions({ fontScale: this.fontScale + step });
          });
          scaleRow.appendChild(ab);
        }
        menu.appendChild(scaleRow);
        addItem("本机转写", this.localCues, () => {
          this.moreMenuOpen = false;
          this.transcribe();
        });
        if (this.onClipPage) {
          addItem("剪藏视频", false, () => {
            this.moreMenuOpen = false;
            this.onClipPage?.();
          });
        }
        bar.appendChild(menu);
      }
    }
  }

  private tick(): void {
    if (!this.video || !this.overlay || this.cues.length === 0) return;
    if (this.player?.classList.contains("ad-showing")) {this.clearCue();this.activeCueIdx=-1;return;}
    const t = this.video.currentTime;

    if (this.loopCue && this.activeCueIdx >= 0) {
      const cur = this.cues[this.activeCueIdx];
      if (cur && t > cur.end) {
        this.video.currentTime = cur.start;
        return;
      }
    }

    const idx = atTime(this.cues,t);
    if (idx < 0) {
      if (this.activeCueIdx !== -1) {
        this.activeCueIdx = -1;
        this.transcriptPanel.setActiveIndex(-1);
        this.clearCue();
      }
      return;
    }

    this.player?.classList.add(HIDE_NATIVE_CLASS);
    if (idx !== this.activeCueIdx) {
      this.activeCueIdx = idx;
      this.transcriptPanel.setActiveIndex(idx);
      this.ensureTranslatedWindow(idx);
      if (idx%20>=15) this.ensureTranslatedWindow(idx+(20-idx%20));
      this.renderCue(this.cues[idx]);
    }
  }

  private ensureTranslatedWindow(startIdx: number): void {
    if(this.localCues || this.tracks.language.startsWith("zh")) return;
    const chunkStart = Math.floor(startIdx / 20) * 20;
    if (this.translatingRanges.has(chunkStart)) return;
    const track=this.cues;
    const slice = track.slice(chunkStart, chunkStart + 20).filter(c=>!c.zh);
    if (!slice.length) return;
    this.translatingRanges.add(chunkStart);
    const texts = slice.map((c) => c.text);
    void sendBgMessage<{ ok?: boolean; translations?: string[] }>({
      type: "SIP_TRANSLATE_BATCH",
      texts,
      target: "zh-CN",
      engine: this.engine,
      title: this.cleanTitle(),
    })
      .then((res) => {
        if (this.cues!==track) return;
        if (!res?.ok || !Array.isArray(res.translations)) {this.translatingRanges.delete(chunkStart);return;}
        slice.forEach((cue, i) => {
          cue.zh = res.translations?.[i] ?? "";
        });
        this.transcriptPanel.setData(this.cues, this.vocabMap);
        if (this.activeCueIdx >= chunkStart && this.activeCueIdx < chunkStart + 20) {
          this.renderCue(this.cues[this.activeCueIdx]);
        }
      })
      .catch(() => {
        if (this.cues===track) this.translatingRanges.delete(chunkStart);
      });
  }

  private renderCue(cue: CaptionCue | undefined): void {
    if (!this.overlay || !cue) return;
    const cueKey = `${cue.start}:${cue.end}:${this.clozeMode ? 1 : 0}:${this.vocabMap.size}:${cue.text}`;
    const existingBox = this.overlay.querySelector<HTMLElement>(".sip-yt-box");
    if (existingBox && existingBox.dataset.cueKey === cueKey) {
      const existingZh = existingBox.querySelector<HTMLElement>(".sip-yt-zh");
      if (cue.zh) {
        const zh = existingZh ?? document.createElement("div");
        zh.className = this.blurZh ? "sip-yt-zh blurred" : "sip-yt-zh";
        zh.textContent = cue.zh;
        if (!existingZh) existingBox.appendChild(zh);
      } else if (existingZh) {
        existingZh.remove();
      }
      this.refreshBar();
      return;
    }

    const box = document.createElement("div");
    box.className = "sip-yt-box";
    box.dataset.cueKey = cueKey;

    const en = document.createElement("div");
    en.className = "sip-yt-en";
    const clozeTargets = this.clozeMode
      ? new Set(
          pickClozeWords(cue.text, new Set(this.vocabMap.keys())).map((w) => w.toLowerCase()),
        )
      : new Set<string>();
    const tokens = cue.text.split(/(\s+)/);
    for (const tok of tokens) {
      if (/^\s+$/.test(tok)) {
        en.appendChild(document.createTextNode(tok));
        continue;
      }
      const clean = tok.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "");
      if (!clean) {
        en.appendChild(document.createTextNode(tok));
        continue;
      }
      if (this.clozeMode && clozeTargets.has(clean.toLowerCase())) {
        const inp = document.createElement("input");
        inp.type = "text";
        inp.className = "sip-yt-cloze";
        inp.placeholder = `${clean[0]}${"_".repeat(Math.min(6, Math.max(1, clean.length - 1)))}`;
        inp.style.width = `${Math.max(66, clean.length * 10 + 18)}px`;
        inp.addEventListener("click", (ev) => {
          ev.stopPropagation();
          this.video?.pause();
        });
        inp.addEventListener("keydown", (ev) => {
          ev.stopPropagation();
          if (ev.key === "Enter") {
            if (inp.value.trim().toLowerCase() === clean.toLowerCase()) {
              inp.className = "sip-yt-cloze ok";
              void this.video?.play().catch(() => {});
            } else {
              inp.className = "sip-yt-cloze err";
            }
          } else if (ev.key === "Tab") {
            ev.preventDefault();
            inp.value = clean;
            inp.className = "sip-yt-cloze ok";
          }
        });
        en.appendChild(inp);
        continue;
      }
      const span = document.createElement("span");
      span.className = this.vocabMap.has(clean.toLowerCase())
        ? "sip-yt-word saved"
        : "sip-yt-word";
      span.textContent = tok;
      span.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.video?.pause();
        const platform = this.getPlatform() ?? "youtube";
        this.onWordClick({
          word: clean,
          sentence: cue.text,
          sentenceZh: cue.zh,
          rect: span.getBoundingClientRect(),
          timestampSec: cue.start,
          videoTitle: this.cleanTitle(),
          sourceUrl: this.buildSourceUrl(cue.start),
          platform,
          thumbnail: captureVideoFrame(this.video),
        });
      });
      en.appendChild(span);
    }
    box.appendChild(en);

    if (cue.zh) {
      const zh = document.createElement("div");
      zh.className = this.blurZh ? "sip-yt-zh blurred" : "sip-yt-zh";
      zh.textContent = cue.zh;
      box.appendChild(zh);
    }

    box.addEventListener("pointerenter", this.scheduleBarShow);
    box.addEventListener("pointerleave", this.scheduleBarHide);
    this.overlay.querySelectorAll(".sip-yt-box").forEach((el) => el.remove());
    const existingBar = this.barEl;
    if (existingBar && existingBar.isConnected) {
      this.overlay.insertBefore(box, existingBar);
    } else {
      this.overlay.appendChild(box);
    }
    this.refreshBar();
  }
}
