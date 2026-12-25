/**
 * [INPUT]: 视频网站播放器、字幕响应和扩展阅读设置。
 * [OUTPUT]: 接收本机字幕，阻止后到的站点字幕覆盖。跟随播放器同步双语字幕、时间轴和学习控件。
 * [POS]: 统一 YouTube、B 站和 Netflix 的字幕交互。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { transcribePage } from "./voicePanel.ts";
import { mergeFragmentedCues, pickClozeWords } from "./captionMerger.ts";
import { sendBgMessage } from "./storage.ts";
import type {
  CaptionCue,
  TranslateEngine,
  VideoPlatform,
  VocabIndexItem,
} from "./types.ts";
import { parseBilibiliCaptions, parseTimedTextPayload, parseVttOrTtmlCaptions, pickPreferredTrack, type PlayerTrack } from "./videoCaptionFormats.ts";
import { ensureYtStyles, HIDE_NATIVE_CLASS, YT_OVERLAY_ID } from "./videoSubtitleStyles.ts";
import { VideoTranscriptPanel } from "./videoTranscriptPanel.ts";

export { parseBilibiliCaptions, parseJson3Captions, parseTimedTextPayload, parseVttOrTtmlCaptions, parseXmlCaptions } from "./videoCaptionFormats.ts";

export function captureVideoFrame(video: HTMLVideoElement | null): string | undefined {
  if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return undefined;
  try {
    const targetW = Math.min(360, video.videoWidth);
    const scale = targetW / video.videoWidth;
    const targetH = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(video, 0, 0, targetW, targetH);
    const webp = canvas.toDataURL("image/webp", 0.72);
    if (webp.startsWith("data:image/webp") && webp.length <= 64_000) return webp;
    const jpg = canvas.toDataURL("image/jpeg", 0.68);
    if (jpg.startsWith("data:image/jpeg") && jpg.length <= 64_000) return jpg;
    return undefined;
  } catch {
    return undefined;
  }
}

export class YouTubeSubtitlesController {
  private enabled = false;
  private blurZh = false;
  private loopCue = false;
  private clozeMode = false;
  private slowMode = false;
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
  private timer: number | null = null;
  private currentVideoKey = "";
  private usingDomFallback = false;
  private lastDomText = "";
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

  constructor(
    onWordClick: YouTubeSubtitlesController["onWordClick"],
    onClipPage?: () => void,
  ) {
    this.onWordClick = onWordClick;
    this.onClipPage = onClipPage;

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
      onClose: () => {
        if (this.activeCueIdx >= 0 && this.cues[this.activeCueIdx]) {
          this.renderCue(this.cues[this.activeCueIdx]);
        }
      },
    });

    // Multi-platform message receiver from MAIN-world public/yt-hook.js
    window.addEventListener("message", (ev) => {
      if (ev.source !== window || ev.data?.source !== "sip-yt-hook") return;
      if (!this.enabled || !this.isSupportedVideoPage()) return;

      if (ev.data.type === "TIMEDTEXT" && typeof ev.data.body === "string") {
        this.applyParsedCues(parseTimedTextPayload(ev.data.body));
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
      if (this.enabled) void this.attachForCurrentPage();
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
        if (this.activeCueIdx >= 0) this.renderCue(this.cues[this.activeCueIdx]);
      } else if (ev.key === "t" || ev.key === "T") {
        this.toggleTranscriptPanel();
      }
    });
  }

  transcribe(): void {
    transcribePage(rows=>{
      if (!this.isSupportedVideoPage()) return;
      this.enabled=true;
      void this.attachForCurrentPage();
      if(!this.video) return;
      this.localCues=true;
      this.applyParsedCues(rows,true);
    });
  }

  private applyParsedCues(parsed: CaptionCue[], local=false): void {
    if (this.localCues && !local) return;
    if (parsed.length === 0) return;
    this.stopDomFallback();
    this.cues = !local && this.smartMerge ? mergeFragmentedCues(parsed) : parsed;
    this.translatingRanges.clear();
    this.activeCueIdx = -1;
    this.ensureOverlayMounted();
    this.transcriptPanel.setData(this.cues, this.vocabMap);
    this.ensureTranslatedWindow(0);
    this.tick();
  }

  toggleTranscriptPanel(): boolean {
    const open = this.transcriptPanel.toggle();
    if (open) {
      this.transcriptPanel.setData(this.cues, this.vocabMap);
      this.transcriptPanel.setActiveIndex(this.activeCueIdx);
      if (this.cues.length > 0) this.ensureTranslatedWindow(Math.max(0, this.activeCueIdx));
    }
    if (this.activeCueIdx >= 0 && this.cues[this.activeCueIdx]) {
      this.renderCue(this.cues[this.activeCueIdx]);
    }
    return open;
  }

  getTranscriptText(): string {
    return this.cues.map((c) => c.text).join("\n").slice(0, 12000);
  }

  setVocabMap(map: Map<string, VocabIndexItem>): void {
    this.vocabMap = map;
    this.transcriptPanel.setData(this.cues, this.vocabMap);
    if (this.activeCueIdx >= 0 && this.cues[this.activeCueIdx]) {
      this.renderCue(this.cues[this.activeCueIdx]);
    }
  }

  setOptions(opts: {
    enabled?: boolean;
    blurZh?: boolean;
    fontScale?: number;
    engine?: TranslateEngine;
    smartMergeCaptions?: boolean;
  }): void {
    if (opts.blurZh !== undefined) this.blurZh = opts.blurZh;
    if (opts.smartMergeCaptions !== undefined) this.smartMerge = opts.smartMergeCaptions;
    if (opts.fontScale !== undefined) {
      this.fontScale = Math.min(1.6, Math.max(0.75, opts.fontScale));
      this.overlay?.style.setProperty("--sip-yt-scale", String(this.fontScale));
    }
    if (opts.engine) this.engine = opts.engine;
    if (opts.enabled !== undefined) {
      this.enabled = opts.enabled;
      if (this.enabled) {
        void this.attachForCurrentPage();
      } else {
        this.detach();
      }
    }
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
      video = document.querySelector<HTMLVideoElement>("video.html5-main-video");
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
    if (!this.getVideoId() || (key === this.currentVideoKey && this.overlay?.isConnected)) return;
    this.detach();
    this.currentVideoKey = key;
    if (!this.ensureOverlayMounted()) {
      window.setTimeout(() => {
        if (this.enabled && this.currentVideoKey === key) void this.attachForCurrentPage();
      }, 600);
      return;
    }

    // Tier 2: ask MAIN-world hook for live tracks / metadata
    window.postMessage({ source: "sip-yt-content", type: "REQUEST_PLAYER_TRACKS" }, "*");

    if (platform === "youtube") {
      const vid = this.getVideoId();
      window.setTimeout(async () => {
        if (!this.enabled || this.currentVideoKey !== key || this.cues.length > 0) return;
        const htmlCues = await this.loadCaptionTrackFromHtml(vid);
        if (htmlCues.length > 0 && this.currentVideoKey === key && this.cues.length === 0) {
          this.applyParsedCues(htmlCues);
        }
      }, 500);
    }

    this.domFallbackTimer = window.setTimeout(() => {
      this.domFallbackTimer = null;
      if (this.enabled && this.currentVideoKey === key && this.cues.length === 0) {
        this.startDomFallback();
      }
    }, 2500);

    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.tick(), 160);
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
    this.stopDomFallback();
    this.transcriptPanel.close();
    this.player?.classList.remove(HIDE_NATIVE_CLASS);
    this.overlay?.remove();
    this.overlay = null;
    this.player = null;
    this.video = null;
    this.cues = [];
    this.localCues = false;
    this.activeCueIdx = -1;
    this.translatingRanges.clear();
    this.lastDomText = "";
    this.currentVideoKey = "";
  }

  private async fetchTrackUrl(baseUrl: string): Promise<void> {
    try {
      const url = baseUrl.includes("fmt=") ? baseUrl : `${baseUrl}&fmt=json3`;
      const body = await fetch(url, { credentials: "include" }).then((r) => r.text());
      const cues = parseTimedTextPayload(body);
      if (cues.length > 0 && this.cues.length === 0) {
        this.applyParsedCues(cues);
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
      const m = html.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\});/);
      if (!m) return [];
      const parsed = JSON.parse(m[1]) as {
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
      const text = segs.map((s) => s.textContent ?? "").join(" ").replace(/\s+/g, " ").trim();
      if (!text || text === this.lastDomText) return;
      this.lastDomText = text;
      const cue: CaptionCue = {
        start: this.video.currentTime,
        end: this.video.currentTime + 4,
        text,
        zh: this.domZhCache.get(text),
      };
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
              if (this.lastDomText === text) {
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

  private tick(): void {
    if (!this.video || !this.overlay || this.cues.length === 0) return;
    const t = this.video.currentTime;

    if (this.loopCue && this.activeCueIdx >= 0) {
      const cur = this.cues[this.activeCueIdx];
      if (cur && t > cur.end) {
        this.video.currentTime = cur.start;
        return;
      }
    }

    const idx = this.cues.findIndex((c) => t >= c.start && t <= c.end);
    if (idx < 0) {
      if (this.activeCueIdx !== -1) {
        this.activeCueIdx = -1;
        this.transcriptPanel.setActiveIndex(-1);
        this.overlay.innerHTML = "";
        this.player?.classList.remove(HIDE_NATIVE_CLASS);
      }
      return;
    }

    this.player?.classList.add(HIDE_NATIVE_CLASS);
    if (idx !== this.activeCueIdx) {
      this.activeCueIdx = idx;
      this.transcriptPanel.setActiveIndex(idx);
      this.ensureTranslatedWindow(idx);
      this.renderCue(this.cues[idx]);
    }
  }

  private ensureTranslatedWindow(startIdx: number): void {
    if(this.localCues) return;
    const chunkStart = Math.floor(startIdx / 20) * 20;
    if (this.translatingRanges.has(chunkStart)) return;
    const slice = this.cues.slice(chunkStart, chunkStart + 20);
    if (slice.length === 0 || slice.every((c) => Boolean(c.zh))) return;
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
        if (!res?.ok || !Array.isArray(res.translations)) return;
        slice.forEach((cue, i) => {
          cue.zh = res.translations?.[i] ?? "";
        });
        this.transcriptPanel.setData(this.cues, this.vocabMap);
        if (this.activeCueIdx >= chunkStart && this.activeCueIdx < chunkStart + 20) {
          this.renderCue(this.cues[this.activeCueIdx]);
        }
      })
      .catch(() => {
        this.translatingRanges.delete(chunkStart);
      });
  }

  private renderCue(cue: CaptionCue | undefined): void {
    if (!this.overlay || !cue) return;
    const box = document.createElement("div");
    box.className = "sip-yt-box";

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

    const bar = document.createElement("div");
    bar.className = this.loopCue || this.transcriptPanel.isOpen() ? "sip-yt-bar pinned" : "sip-yt-bar";

    const mkBtn = (label: string, active: boolean, onClick: () => void) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = active ? "sip-yt-btn active" : "sip-yt-btn";
      btn.textContent = label;
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (ev.isTrusted) onClick();
      });
      return btn;
    };

    if (this.cues.length > 0) {
      bar.appendChild(mkBtn("上一句", false, () => this.jumpCue(-1)));
      bar.appendChild(
        mkBtn(this.loopCue ? "循环中" : "单句循环", this.loopCue, () => {
          this.loopCue = !this.loopCue;
          this.renderCue(cue);
        }),
      );
      bar.appendChild(mkBtn("下一句", false, () => this.jumpCue(1)));
      bar.appendChild(
        mkBtn(this.transcriptPanel.isOpen() ? "收起字幕栏" : "字幕栏", this.transcriptPanel.isOpen(), () => {
          this.toggleTranscriptPanel();
        }),
      );
    }
    bar.appendChild(
      mkBtn(this.clozeMode ? "退出听写" : "听写", this.clozeMode, () => {
        this.clozeMode = !this.clozeMode;
        this.renderCue(cue);
      }),
    );
    bar.appendChild(
      mkBtn(this.slowMode ? "0.75x" : "1.0x", this.slowMode, () => {
        this.slowMode = !this.slowMode;
        if (this.video) this.video.playbackRate = this.slowMode ? 0.75 : 1.0;
        this.renderCue(cue);
      }),
    );
    bar.appendChild(
      mkBtn(this.blurZh ? "显示中文" : "模糊中文", this.blurZh, () => {
        this.blurZh = !this.blurZh;
        this.renderCue(cue);
      }),
    );
    bar.appendChild(mkBtn("本机转写", this.localCues, () => this.transcribe()));
    bar.appendChild(
      mkBtn("A-", false, () => {
        this.setOptions({ fontScale: this.fontScale - 0.1 });
      }),
    );
    bar.appendChild(
      mkBtn("A+", false, () => {
        this.setOptions({ fontScale: this.fontScale + 0.1 });
      }),
    );
    if (this.onClipPage) {
      bar.appendChild(mkBtn("剪藏", false, () => this.onClipPage?.()));
    }

    this.overlay.innerHTML = "";
    this.overlay.appendChild(box);
    this.overlay.appendChild(bar);
  }
}
