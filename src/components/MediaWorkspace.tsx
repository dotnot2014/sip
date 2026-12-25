/**
 * [INPUT]: AudioSubtitles 复用播放器时间和句子跳转。mediaReading 决定可见标签和专注状态。MediaFocusBar 复用原播放器。 desktopFiles 提供本机路径或文件操作文案。appStore 按单集提交收藏并公开写入状态。workspaceLayout 提供播放列宽。listeningSession 控制精听与队列。StudyDialog 操作字幕和时间轴。subtitleAt 定位当前句。Popup 在根层显示菜单。SipTooltip 提供播放器与顶栏按钮自定义悬停提示。WalkView 提供漫步返回按钮。SIP_ACCENT 提供品牌橙。youtubePlayer 提供 YouTube 内嵌桥接与原生流容灾。depends on nsh primitives (AudioPlayer, Video, WebView, Clipboard, openUrl), mediaSurface 与 PlaybackControls, appStore, bookStore (bookServer), Splitter, MediaCompanionPanel, MediaTranscriptBody, Icons, SipPixelFriend
 * [OUTPUT]: 换位不改变栏宽。专注时保留同一播放会话。 播放器和字幕栏共享最小宽度。右括号键切换字幕栏。分别反馈音频与原生视频播放失败。在暂停、切集与卸载时强制落盘未满 45 秒的收听/观看心跳，杜绝短时段精听漏记。exports MediaWorkspace 视频点按、全屏、节目倍速与逐句跳转 with official YouTube embed-first playback (6s prewarm, 20s start/buffer watchdogs, chrome-free shield), 3-tier native stream failover with mid-play stall watchdog & pre-expiry renewal, in-video bilingual subtitle overlay, zero-reload native fullscreen, draggable split ratio, and collapsible companion panel
 * [POS]: Right main pane of SipShell when browsing Video & Podcast (SubCast) channels
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { toFileUrl } from "../utils/desktopFiles";
import { t } from "../utils/i18n";
import { StudyDialog } from "./StudyDialog";
import { LookupSentence, wordCardsEnabled, wordCardVisible, type WordSource } from "./WordCard";
import { listeningSession } from "../store/listening";
import { timedLines,upNext,pane,editLine,playhead,findTick,finding,loopLine } from "../store/study";
import { sipButtonTransition, sipColorTransition, sipIconPressStyle, sipPressStyle } from "../utils/motion";
import { Popup, popupAnchor, SipPopoverCard } from "./Popup";
import {
  AudioPlayer,
  cleanup,
  Clipboard,
  colorScheme,
  computed,
  createMotion,
  effect,
  Image,
  openUrl,
  Scroll,
  signal,
  Text,
  untracked,
  Video,
  type VideoRef,
  View,
  WebView,
  type WebViewRef,
} from "nsh";
import { activeThemePalette, SIP_ACCENT, SIP_LAYOUT } from "../utils/tokens";
import { bookServer } from "../store/bookStore";
import {
  buildYoutubeCmdScript,
  buildYoutubeEmbedHtml,
  buildYoutubeEmbedUrl,
  isValidYoutubeId,
  isYoutubeBotCheckError,
  nextNativeStreamMode,
  parseYoutubeEmbedMessage,
  shouldPreferEmbed,
  YOUTUBE_EMBED_FALLBACK_ORIGIN,
  youtubeErrorMessage,
  type YoutubeEmbedCmd,
  type YoutubeStreamMode,
} from "../utils/youtubePlayer";
import { mediaSurface, playerAction, subtitleAt } from "../store/playback";
import {
  consumeEpisodeHandoff,
  globalAudioPlaying,
  globalAudioTime,
  globalEpisode,
  handoffEpisodeToMiniPlayer,
  isGlobalEpisodeActive,
  stopGlobalEpisode,
} from "../store/globalAudio";
import { MEDIA_RATES, RateMenu, SeekBar, VolumeMenu } from "./PlaybackControls";
import { sipApi } from "../api/client";
import {
  activeEpisodeDetail,
  savingEpisodeFavorite as favSaving,
  toggleEpisodeFavorite,
  activeTasks,
  cardDeckNavTick,
  companionPrefs,
  episodeLoading,
  mediaBusyLabel,
  mediaFullscreen,
  mediaPanelWidth,
  mediaPanelVisible,
  unifiedSettings,
  notify,
  openEpisode,
  pendingChatFocus,
  previewSession,
  readerReturnStack,
  returnFromPreview,
  returnToPreviousArticle,
  revealLocalMediaById,
  sidebarVisible,
  sipSettings,
  syncEpisodeProgressResult,
  transcriptFetchErrors,
  translateActiveEpisode,
  translatedTitles,
  updateSipTypography,
  updateCompanionPrefs,
} from "../store/appStore";
import { pendingMediaCompanionTab } from "../store/firstTouch";
import { isNonChineseText } from "../utils/bilingual";
import {
  resolveEnglishFontFamily,
  resolveEnglishFontSize,
  resolveFontFamily,
} from "../utils/fonts";
import { formatClock, formatDuration, formatRelativeTime } from "../utils/format";
import { showEpisodeMediaContextMenu } from "../utils/mediaContextMenu";
import { normalizeSubColor } from "../utils/subtitleColors";
import { isLiveGap, pieceAt, segmentProgress, wrapCjkLines } from "../utils/subtitlePieces";
import { isCjk } from "../utils/subtitleText";
import { SubtitleStyleEditor } from "./SubtitleStyleEditor";
import { openBilibiliLogin } from "./BilibiliLoginDialog";
import { openTedLogin } from "./TedLoginDialog";
import { openYouTubeLogin } from "./YouTubeLoginDialog";

const isBiliVideoId = (vid?: string | null): boolean => Boolean(vid && vid.startsWith("bili:"));
const isTedVideoId = (vid?: string | null): boolean => Boolean(vid && vid.startsWith("ted:"));
const videoWatchUrl = (vid: string, startSec = 0): string => {
  if (vid.startsWith("bili:")) {
    const bvid = vid.slice(5);
    return `https://www.bilibili.com/video/${bvid}${startSec > 5 ? `?t=${Math.floor(startSec)}` : ""}`;
  }
  if (vid.startsWith("ted:")) {
    const slug = vid.slice(4);
    return `https://www.ted.com/talks/${slug}`;
  }
  return `https://www.youtube.com/watch?v=${vid}${startSec > 5 ? `&t=${Math.floor(startSec)}s` : ""}`;
};
import {
  Bookmark,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Ellipsis,
  ExternalLink,
  Feather,
  Headphones,
  Ico,
  Languages,
  Maximize2,
  Minimize2,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightOpen,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Subtitles,
  Tv,
} from "./Icons";
import { MediaCompanionPanel } from "./MediaCompanionPanel";
import { MediaFocusBar } from "./MediaFocusBar";
import { type CompanionTab, visibleMediaTab, mediaFocus, mediaFocused } from "../store/mediaReading";
import { AudioSubtitles } from "./AudioSubtitles";
import { MediaTranscriptBody } from "./MediaTranscriptBody";
import { SipEmptyState } from "./SipEmptyState";
import { SipLiveEq, SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";
import { Splitter } from "./Splitter";
import { ReaderReturnButton } from "./AmbientRecallCards";
import { isFromWalk, WalkReturn } from "./WalkView";

import {
  PLAYER_MIN as MIN_STAGE_WIDTH, COMPANION_MIN as MIN_PANEL_WIDTH, PLAYER_GUTTER,
} from "../utils/workspaceLayout";
const EMBED_BLOCK_TTL_MS = 5 * 60_000;
const sessionEmbedBlocked = new Set<string>();
const sessionPreferNative = new Set<string>();
let embedFailCount = 0;
let embedBlockedUntil = 0;

function markEmbedUnreachable(hard = false) {
  embedFailCount += 1;
  if (hard || embedFailCount >= 2) {
    embedBlockedUntil = Date.now() + EMBED_BLOCK_TTL_MS;
  }
}

function isEmbedUnreachable(): boolean {
  return Date.now() < embedBlockedUntil;
}

export function MediaWorkspace(props: { sidebarInline?: boolean; onToggleNavigation?: () => void } = {}) {
  const activeTab = signal<CompanionTab>("transcript");
  const panelOpen = mediaPanelVisible;
  const isSideLayout = computed(() => sipSettings().mediaLayout !== "below");
  const focused = () => mediaFocused() && !mediaFullscreen();
  const transcriptTab = () => isSideLayout() || focused();
  const shownTab = computed(() => visibleMediaTab(activeTab(), companionPrefs().mediaTabs, transcriptTab()));
  const left = () => companionPrefs().mediaPanelLeft;
  const reversed = () => left() && panelOpen() && !mediaFullscreen() && !focused();
  const motion = createMotion();
  function transition() {
    void motion.play({keyframes:{opacity:[0.74,1]},duration:180});
  }
  function toggleFocus() {
    // 上下布局的字幕在播放器下方。进入专注时保持当前正在看的页。
    activeTab.set(shownTab());
    mediaFocus.set(focused() ? "off" : "reading");
    transition();
  }
  cleanup(() => mediaFocus.set("off"));
  const navigationVisible = () => props.sidebarInline ?? sidebarVisible();
  const toggleNavigation = () => {
    if (props.onToggleNavigation) props.onToggleNavigation();
    else sidebarVisible.update(v => !v);
  };

  effect(() => {
    const epId = activeEpisodeDetail()?.episode.id;
    const focus = pendingChatFocus();
    if (!epId || !focus) return;
    if (focus === `media:${epId}`) {
      panelOpen.set(true);
      activeTab.set("chat");
      pendingChatFocus.set(null);
    }
  });
  effect(() => {
    const epId = activeEpisodeDetail()?.episode.id;
    const req = pendingMediaCompanionTab();
    if (!epId || !req) return;
    if (req.episodeId === epId) {
      panelOpen.set(true);
      activeTab.set(req.tab);
      pendingMediaCompanionTab.set(null);
    }
  });
  const paused = signal(true);
  const currentTime = signal(0);
  const duration = signal(0);
  const rate = signal<number>(1);

  const videoMode = signal<"native" | "embed">("native");
  const nativeStreamMode = signal<YoutubeStreamMode | null>(null);
  const videoStreamUrl = signal<string | null>(null);
  const resolvingStream = signal(false);
  const audioBuffering = signal(false);
  const videoBuffering = signal(false);
  const embedStartSec = signal(0);
  const embedReady = signal(false);
  const embedError = signal<string | null>(null);
  const embedReloadNonce = signal(0);
  const nativeAuthRequired = signal(false);
  const audioError = signal<string | null>(null);
  const nativeVideoError = signal<string | null>(null);

  const moreMenuOpenAnchor = popupAnchor();
  const moreMenuOpen = signal(false);
  const styleMenuAnchor = popupAnchor();
  const styleMenuOpen = signal(false);
  const notesOpen = signal(false);
  const notesArea = signal(420);
  const enginePickerOpen = signal(false);
  const autoFetchingSub = signal(false);
  const scrubWidth = signal(420);
  const workspaceWidth = signal(0);
  const readingWidth = () => Math.min(752, Math.max(0, workspaceWidth() - 2 * SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT));
  const previewWidth = () => Math.min(320, Math.max(0, (workspaceWidth() - readingWidth()) / 2 - 24));
  const panelWidth = () => focused() ? readingWidth() : effectivePanelWidth();
  const normalStage = () => !mediaFullscreen() && !focused();

  /** Max right-panel width that always preserves MIN_STAGE_WIDTH for the player/transcript stage. */
  const maxPanelWidth = computed(() => {
    const total = workspaceWidth();
    if (total <= 0) return 680;
    return Math.max(MIN_PANEL_WIDTH, Math.min(680, total - MIN_STAGE_WIDTH - PLAYER_GUTTER));
  });

  /** Responsive right-panel width: adapts gracefully on narrow windows without clipping or crushing the stage. */
  const effectivePanelWidth = computed(() => {
    const total = workspaceWidth();
    const desired = mediaPanelWidth();
    if (total <= 0) return desired;
    if (total < MIN_STAGE_WIDTH + MIN_PANEL_WIDTH + PLAYER_GUTTER) {
      return Math.max(250, Math.min(desired, Math.floor(total * 0.42)));
    }
    return Math.max(MIN_PANEL_WIDTH, Math.min(desired, maxPanelWidth()));
  });

  let videoRef: VideoRef | undefined;
  let embedWebViewRef: WebViewRef | undefined;
  let nativeStallTimer: ReturnType<typeof setTimeout> | undefined;
  let nativeWatchTimer: ReturnType<typeof setInterval> | undefined;
  let nativeExpiryTimer: ReturnType<typeof setTimeout> | undefined;
  let embedWarmTimer: ReturnType<typeof setTimeout> | undefined;
  let embedStartTimer: ReturnType<typeof setTimeout> | undefined;
  let embedBufferTimer: ReturnType<typeof setTimeout> | undefined;
  let audioPlayer: AudioPlayer | null = null;
  let lastLoadedId: string | null = null;
  let lastLoadedVideoId: string | null = null;
  let nativeStuckAt = 0;
  let nativeNudged = false;
  let nativeWatchLastT = 0;
  let nativeLoadedOnce = false;
  let lastNativeRefreshAt = 0;
  let embedStarted = false;
  let embedFallbackAttempted = false;
  const volume=signal(1), muted=signal(false);
  const level=()=>muted()?0:volume();
  const dragTime=signal<number|null>(null);
  const readingStop=signal(0);
  const rateKey=()=>activeEpisodeDetail()?.episode.showId || "single";
  const timingSource = computed(() => {
    const det = activeEpisodeDetail();
    if (!det) return null;
    return { transcript: det.transcript, study: det.study };
  });
  const timed = computed(() => {
    const src = timingSource();
    if (!src) return [];
    return timedLines({ transcript: src.transcript, study: src.study } as Parameters<typeof timedLines>[0]);
  });
  const listening=listeningSession({lines:timed,paused,toggle:togglePlay,seek:seekTo,card:wordCardVisible,native:()=>videoMode()!=="embed" || embedReady(),stopReading:()=>readingStop.update(n=>n+1)});
  const surface=mediaSurface(action=>{
    if(action==="find"){
      if(!activeEpisodeDetail()?.transcript)return;
      if(mediaFullscreen())setFullscreen(false);
      if(transcriptTab()){panelOpen.set(true);activeTab.set("transcript");}
      finding.set(true);findTick.update(n=>n+1);return;
    }
    if(pane())return;
    if ((action === "back" || action === "forward") && panelOpen() && !mediaFullscreen() && shownTab() === "cards") {
      cardDeckNavTick.update((s) => ({ dir: action === "back" ? -1 : 1, n: s.n + 1 }));
      return;
    }
    const video=!!activeEpisodeDetail()?.episode.videoId;
    if(video && videoMode()==="embed" && !embedReady() && action!=="toggle")return;
    switch(action){
      case "toggle":togglePlay();break;
      case "back":listening.jump(currentTime()-15);break;
      case "forward":listening.jump(currentTime()+30);break;
      case "shortBack":listening.jump(currentTime()-5);break;
      case "shortForward":listening.jump(currentTime()+5);break;
      case "previous":case "next":{
        const lines=timed();
        const pos=currentTime();
        const line=action==="next"?lines.find(l=>l.start>pos+0.05)
          :lines.filter(l=>l.start<pos-0.05).filter(l=>l.start!==lines[activeSegmentIndex()]?.start).pop();
        if(line)listening.jump(line.start);
        break;
      }
      case "faster":case "slower":{
        const next=action==="faster"?MEDIA_RATES.find(r=>r>rate()):MEDIA_RATES.filter(r=>r<rate()).pop();
        if(next)changeSpeed(next);
        break;
      }
      case "mute":toggleMute();break;
      case "louder":case "quieter":{
        volume.set(Math.max(0,Math.min(1,Math.round(level()*10+(action==="louder"?1:-1))/10)));
        muted.set(false);
        if(audioPlayer)audioPlayer.volume=level();
        if(videoMode()==="embed")sendEmbedCmd({type:"setVolume",volume:level(),muted:muted()});
        break;
      }
      case "larger":case "smaller":
        void updateSipTypography({subtitleFontSize:Math.max(12,Math.min(32,subFontSize()+(action==="larger"?1:-1)))});
        break;
      case "captions":
        void updateSipTypography({subtitleMode:subMode()==="bilingual"?"zh":subMode()==="zh"?"en":"bilingual",videoSubtitleOverlay:true});
        break;
    }
  },()=>!paused(),()=>!!activeEpisodeDetail()?.episode.videoId);
  const setFullscreen=surface.fullscreen;
  function toggleMute(){
    if(!volume()){volume.set(1);muted.set(false);}else muted.set(!muted());
    if(audioPlayer)audioPlayer.volume=level();
    if(videoMode()==="embed")sendEmbedCmd({type:"setVolume",volume:level(),muted:muted()});
  }
  function clearNativeStallTimer(){
    if(nativeStallTimer!==undefined){
      clearTimeout(nativeStallTimer);
      nativeStallTimer=undefined;
    }
  }
  function clearNativeWatchTimer(){
    if(nativeWatchTimer!==undefined){
      clearInterval(nativeWatchTimer);
      nativeWatchTimer=undefined;
    }
    nativeStuckAt=0;
    nativeNudged=false;
  }
  function clearNativeExpiryTimer(){
    if(nativeExpiryTimer!==undefined){
      clearTimeout(nativeExpiryTimer);
      nativeExpiryTimer=undefined;
    }
  }
  function clearEmbedTimers(){
    if(embedWarmTimer!==undefined){
      clearTimeout(embedWarmTimer);
      embedWarmTimer=undefined;
    }
    if(embedStartTimer!==undefined){
      clearTimeout(embedStartTimer);
      embedStartTimer=undefined;
    }
    if(embedBufferTimer!==undefined){
      clearTimeout(embedBufferTimer);
      embedBufferTimer=undefined;
    }
  }
  let handoffAutoPlayTimer: ReturnType<typeof setTimeout> | undefined;
  function clearHandoffAutoPlayTimer() {
    if (handoffAutoPlayTimer !== undefined) {
      clearTimeout(handoffAutoPlayTimer);
      handoffAutoPlayTimer = undefined;
    }
  }
  function clearAllMediaTimers(){
    clearHandoffAutoPlayTimer();
    clearNativeStallTimer();
    clearNativeWatchTimer();
    clearNativeExpiryTimer();
    clearEmbedTimers();
  }
  function preferEmbedFor(videoId:string):boolean{
    const sub=unifiedSettings()?.subcast;
    const customProxy=typeof sub?.proxy==="string"?String(sub.proxy):"";
    return shouldPreferEmbed(videoId,{
      embedBlocked:sessionEmbedBlocked.has(videoId),
      embedUnreachable:isEmbedUnreachable(),
      customProxy,
      preferNative:sessionPreferNative.has(videoId),
    });
  }
  function startEmbedTimers(videoId:string){
    clearEmbedTimers();
    embedWarmTimer=setTimeout(()=>{
      embedWarmTimer=undefined;
      if(videoMode()!=="embed" || paused() || embedStarted)return;
      if(activeEpisodeDetail()?.episode.videoId!==videoId)return;
      void sipApi.resolveVideoStream(videoId,false,"native-hls").catch(()=>{});
    },6_000);
    embedStartTimer=setTimeout(()=>{
      embedStartTimer=undefined;
      if(videoMode()!=="embed" || paused() || embedStarted)return;
      if(activeEpisodeDetail()?.episode.videoId!==videoId)return;
      markEmbedUnreachable(true);
      embedFallbackAttempted=true;
      sessionPreferNative.add(videoId);
      notify("YouTube 官方播放器加载超时，已自动切换为原生直连流");
      void loadNativeVideoStream(videoId,"native-hls",false);
    },20_000);
  }
  function sendEmbedCmd(cmd:YoutubeEmbedCmd){
    if(videoMode()!=="embed" || !embedReady() || !embedWebViewRef)return;
    embedWebViewRef.injectJavaScript(buildYoutubeCmdScript(cmd));
  }
  function switchToEmbedMode(message?:string){
    clearAllMediaTimers();
    playRequestId++;
    resolvingStream.set(false);
    videoStreamUrl.set(null);
    nativeStreamMode.set(null);
    nativeLoadedOnce=false;
    embedError.set(null);
    nativeAuthRequired.set(false);
    embedReady.set(false);
    embedStarted=false;
    embedStartSec.set(Math.floor(currentTime()));
    videoBuffering.set(true);
    paused.set(false);
    videoMode.set("embed");
    const vid=activeEpisodeDetail()?.episode.videoId;
    if(vid)startEmbedTimers(vid);
    if(message)notify(message);
  }
  let playRequestId = 0;
  let playAnchorSec = 0;
  let savedPosition=0;
  let resumeVideo=0;
  function persistPosition(force = false, completed = false) {
    const dur = duration();
    const rawSec = currentTime();
    const seconds = completed && Number.isFinite(dur) && dur > 0 ? Math.max(rawSec, dur) : rawSec;
    if (!lastLoadedId || !Number.isFinite(seconds)) return;
    if (!completed && (seconds === savedPosition || (!force && Math.abs(seconds - savedPosition) < 10))) {
      return;
    }
    const targetId = lastLoadedId;
    savedPosition = seconds;
    void sipApi
      .setEpisodeProgress(targetId, seconds, {
        completed,
        duration: Number.isFinite(dur) && dur > 0 ? dur : undefined,
      })
      .then((res) => {
        syncEpisodeProgressResult(targetId, seconds, res);
      })
      .catch(() => {});
  }
  const autoFetchedIds = new Set<string>();
  const autoTranslatedIds = new Set<string>();

  /** True while user intends playback AND stream is still resolving or buffering (before true playback). */
  const isPlaybackLoading = computed(
    () => !paused() && (resolvingStream() || audioBuffering() || videoBuffering())
  );
  /** True ONLY once audio/video has genuinely started advancing (Pause icon & live EQ). */
  const isActuallyPlaying = computed(() => !paused() && !isPlaybackLoading());

  // Record genuine playback duration every 15s AND flush trailing 2-45s on pause, episode switch, or unmount
  let lastHeartbeatAt = 0;
  let lastHeartbeatDetail: {
    episodeId: string;
    showId: string;
    sourceTitle: string;
    itemTitle: string;
    translated: boolean;
  } | null = null;

  function captureHeartbeatDetail() {
    const det = activeEpisodeDetail();
    if (!det) return null;
    const mode = sipSettings().subtitleMode || "bilingual";
    const translated = mode !== "en" && Boolean(det.zh && det.zh.some(Boolean));
    return {
      episodeId: det.episode.id,
      showId: det.episode.showId || "single",
      sourceTitle: det.show?.title || det.episode.showTitle || "单集",
      itemTitle: det.episode.title,
      translated,
    };
  }

  function flushMediaHeartbeat(keepRunning: boolean) {
    const now = Date.now();
    if (lastHeartbeatAt > 0 && lastHeartbeatDetail) {
      const deltaSec = (now - lastHeartbeatAt) / 1000;
      const snap = lastHeartbeatDetail;
      if (deltaSec >= 2 && deltaSec <= 45) {
        void sipApi
          .recordLearningHeartbeat({
            modality: "media",
            itemId: snap.episodeId,
            sourceId: snap.showId,
            sourceTitle: snap.sourceTitle,
            itemTitle: snap.itemTitle,
            seconds: deltaSec,
            translated: snap.translated,
          })
          .catch(() => {});
      }
    }
    if (keepRunning) {
      lastHeartbeatAt = now;
      lastHeartbeatDetail = captureHeartbeatDetail();
    } else {
      lastHeartbeatAt = 0;
      lastHeartbeatDetail = null;
    }
  }

  effect(() => {
    if (isActuallyPlaying()) {
      if (lastHeartbeatAt === 0) {
        lastHeartbeatAt = Date.now();
        lastHeartbeatDetail = captureHeartbeatDetail();
      }
    } else if (lastHeartbeatAt > 0) {
      untracked(() => flushMediaHeartbeat(false));
    }
  });

  const heartbeatTimer = setInterval(() => {
    if (!isActuallyPlaying()) {
      if (lastHeartbeatAt > 0) flushMediaHeartbeat(false);
      return;
    }
    if (lastHeartbeatAt === 0) {
      lastHeartbeatAt = Date.now();
      lastHeartbeatDetail = captureHeartbeatDetail();
      return;
    }
    flushMediaHeartbeat(true);
  }, 15_000);
  cleanup(() => {
    clearInterval(heartbeatTimer);
    flushMediaHeartbeat(false);
  });

  const episodeTitleZh = computed(() => {
    const ep = activeEpisodeDetail()?.episode;
    if (!ep) return null;
    const zh = translatedTitles()[ep.id];
    return zh && zh !== ep.title ? zh : null;
  });

  const activeFontFamily = computed(() => resolveFontFamily(companionPrefs().subtitleFont));
  const activeEnglishFontFamily = computed(() =>
    resolveEnglishFontFamily(sipSettings().englishFontFamily, companionPrefs().subtitleFont)
  );
  const subMode = computed(() => sipSettings().subtitleMode || "bilingual");
  const zhFirst = computed(() => (sipSettings().subtitleOrder || "zh-first") === "zh-first");
  const subFontSize = computed(() => sipSettings().subtitleFontSize || 15);
  const hasAudioCaptions = computed(() => isSideLayout() && !activeEpisodeDetail()?.episode.videoId && timed().length > 0);
  const audioCaptionsOn = computed(() => sipSettings().audioSubtitles !== false);
  const audioCaptionAction = () => t(audioCaptionsOn() ? "media.hideAudioSubs" : "media.showAudioSubs");
  const videoOverlayOn = computed(() => sipSettings().videoSubtitleOverlay !== false);

  function disposeAudio() {
    if (audioPlayer) {
      try {
        audioPlayer.pause();
        audioPlayer.dispose();
      } catch {
        // ignore
      }
      audioPlayer = null;
    }
  }

  cleanup(() => {
    clearAllMediaTimers();
    if (lastLoadedVideoId && resolvingStream()) {
      void sipApi.cancelAiJob({ requestId: `yt-stream:${lastLoadedVideoId}` }).catch(() => {});
    }
    const det = untracked(() => activeEpisodeDetail());
    const shouldHandoff = Boolean(
      !untracked(() => paused()) &&
      audioPlayer &&
      det &&
      !det.episode.videoId &&
      (det.episode.audioUrl || det.study?.audioPath)
    );
    const handoffSec = shouldHandoff ? untracked(() => currentTime()) : 0;
    const handoffDur = shouldHandoff ? untracked(() => duration()) : 0;
    const handoffRate = shouldHandoff ? untracked(() => rate()) : 1;
    persistPosition(true);
    disposeAudio();
    playRequestId++;
    if (shouldHandoff && det) {
      handoffEpisodeToMiniPlayer(det, handoffSec, handoffDur, handoffRate);
    }
  });

  // Reset media state on episode change & silently check official/shared transcript like SubCast
  effect(() => {
    const det = activeEpisodeDetail();
    const id = det?.episode.id ?? null;
    if (id !== lastLoadedId) {
      untracked(() => {
        flushMediaHeartbeat(false);
        persistPosition(true);
      });
      if (lastLoadedVideoId && untracked(() => resolvingStream())) {
        void sipApi.cancelAiJob({ requestId: `yt-stream:${lastLoadedVideoId}` }).catch(() => {});
      }
      mediaFocus.set("off");
      lastLoadedId = id;
      lastLoadedVideoId = det?.episode.videoId ?? null;
      listening.reset();
      if(id)untracked(()=>upNext.set(upNext().filter(item=>item.id!==id)));
      surface.cancelClick();
      untracked(()=>{
        if(mediaFullscreen()&&!det?.episode.videoId)setFullscreen(false);
        const pref=unifiedSettings()?.subcast;
        const stored=sipSettings().showRates?.[rateKey()] ?? (pref?.showRates as Record<string,number>)?.[rateKey()] ?? pref?.playbackRate;
        rate.set(MEDIA_RATES.includes(Number(stored))?Number(stored):1);
      });
      playRequestId++;
      clearAllMediaTimers();
      disposeAudio();
      nativeLoadedOnce = false;
      lastNativeRefreshAt = 0;
      embedStarted = false;
      embedFallbackAttempted = false;
      paused.set(true);
      resolvingStream.set(false);
      audioBuffering.set(false);
      videoBuffering.set(false);
      videoStreamUrl.set(null);
      nativeStreamMode.set(null);
      videoMode.set("native");
      embedReady.set(false);
      embedError.set(null);
      nativeAuthRequired.set(false);
      autoFetchingSub.set(false);
      audioError.set(null);
      nativeVideoError.set(null);
      embedWebViewRef = undefined;
      let handoffPos: number | null = null;
      let handoffAutoPlay = false;
      if (id) {
        const consumed = untracked(() => consumeEpisodeHandoff(id));
        if (consumed) {
          handoffPos = consumed.seconds;
          handoffAutoPlay = consumed.autoPlay;
        } else if (untracked(() => globalEpisode()?.id) === id) {
          handoffPos = untracked(() => globalAudioTime());
          handoffAutoPlay = untracked(() => globalAudioPlaying());
          untracked(() => stopGlobalEpisode({ silent: true }));
        }
      }
      savedPosition = handoffPos !== null ? handoffPos : (det?.episode.progress ?? 0);
      currentTime.set(savedPosition);playhead.set(savedPosition);
      duration.set(det?.episode.duration ?? 0);
      embedStartSec.set(Math.floor(savedPosition));
      if (handoffAutoPlay && id && det) {
        const targetId = id;
        const targetSec = savedPosition;
        const isPlayableAudio = !det.episode.videoId && Boolean(det.episode.audioUrl || det.study?.audioPath);
        const isPlayableVideo = Boolean(det.episode.videoId);
        if (isPlayableAudio || isPlayableVideo) {
          clearHandoffAutoPlayTimer();
          handoffAutoPlayTimer = setTimeout(() => {
            handoffAutoPlayTimer = undefined;
            if (lastLoadedId === targetId && untracked(() => paused()) && !audioPlayer) {
              if (isPlayableVideo && targetSec > 0) seekTo(targetSec);
              else togglePlay();
            }
          }, 0);
        }
      }
      notesOpen.set(false);
      enginePickerOpen.set(false);
      moreMenuOpen.set(false);
      styleMenuOpen.set(false);
    }

    const needsCuratedHydration = Boolean(det?.episode.deep && (!det.deepArticle || !det.guide));
    if (
      det &&
      !episodeLoading() &&
      (!det.transcript || needsCuratedHydration) &&
      (sipSettings().autoFetchSubtitles !== false || needsCuratedHydration) &&
      !autoFetchedIds.has(det.episode.id)
    ) {
      const targetId = det.episode.id;
      autoFetchedIds.add(targetId);
      autoFetchingSub.set(true);
      void sipApi
        .fetchTranscript(targetId)
        .then((res) => {
          const nextId = res.episodeId || targetId;
          const nextErrs = { ...transcriptFetchErrors() };
          delete nextErrs[targetId];
          delete nextErrs[nextId];
          transcriptFetchErrors.set(nextErrs);
          const curId = activeEpisodeDetail()?.episode.id;
          if (
            (res.transcript || res.hasSharedGuide || res.hasSharedArticle) &&
            (curId === targetId || curId === nextId)
          ) {
            void openEpisode(nextId);
          }
        })
        .catch((e) => {
          const msg = String(e).replace(/^Error:\s*/, "");
          transcriptFetchErrors.set({ ...transcriptFetchErrors(), [targetId]: msg });
        })
        .finally(() => {
          if (activeEpisodeDetail()?.episode.id === targetId) {
            autoFetchingSub.set(false);
          }
        });
    }

    // SubCast-style automatic streaming translation when a foreign transcript is ready in bilingual/Chinese mode
    if (
      det &&
      det.transcript &&
      det.transcript.segments.length > 0 &&
      subMode() !== "en" &&
      sipSettings().autoTranslateSubtitles !== false &&
      !autoTranslatedIds.has(det.episode.id)
    ) {
      const hasZh = Boolean(det.zh && det.zh.some((line) => Boolean(line && line.trim())));
      if (!hasZh) {
        const sample = det.transcript.segments
          .slice(0, 12)
          .map((s) => s.text)
          .join(" ");
        const latin = (sample.match(/[A-Za-z]/g) ?? []).length;
        const cjk = (sample.match(/[\u4e00-\u9fff]/g) ?? []).length;
        if (latin >= 24 && cjk * 3 < latin) {
          autoTranslatedIds.add(det.episode.id);
          void translateActiveEpisode(det.episode.id, "auto", false, undefined, true);
        }
      }
    }
  });

  // 节目与朗读只保留一个声源。
  effect(()=>{
    if(!paused())readingStop.update(n=>n+1);
    else untracked(()=>persistPosition(true));
  });

  const locateSubtitle = computed(()=>subtitleAt(timed()));
  const activeSegmentIndex = computed(()=>locateSubtitle()(currentTime()));

  const liveSubtitle = computed(() => {
    const det = activeEpisodeDetail();
    const segs = det?.transcript?.segments;
    const isTranscribing = Boolean(
      det && activeTasks().some((t) => t.id === `transcribe:${det.episode.id}` && !t.done)
    );
    const t = currentTime();
    if (!det || !segs || segs.length === 0) {
      return isTranscribing
        ? { isLive: false, inGap: true, orig: "", zh: null, zhLines: [] as string[], zhCompact: false, segText: "", fullZh: undefined as string | undefined, start: 0, end: 0 }
        : null;
    }
    const idx = activeSegmentIndex();
    if (idx < 0 && t > 0) {
      const heard = segs.reduce((m, s) => Math.max(m, s.end), 0);
      if (isTranscribing && isLiveGap(segs, heard, t)) {
        return { isLive: false, inGap: true, orig: "", zh: null, zhLines: [] as string[], zhCompact: false, segText: "", fullZh: undefined as string | undefined, start: 0, end: 0 };
      }
      return null;
    }
    const showIdx = idx >= 0 ? idx : 0;
    const seg = segs[showIdx];
    if (!seg) return null;
    const timedSeg = timed()[showIdx] ?? seg;
    const prog = segmentProgress({ start: timedSeg.start, end: timedSeg.end, words: seg.words }, t);
    const origPiece = pieceAt(seg.text, isCjk(seg.text), prog);
    const rawZh = det.zh?.[showIdx] ?? null;
    const zhPiece = rawZh ? pieceAt(rawZh, true, prog) : null;
    const wrapped = zhPiece ? wrapCjkLines(zhPiece, mediaFullscreen() ? 22 : 16) : { lines: [], compact: false };
    return {
      isLive: idx >= 0,
      inGap: false,
      orig: origPiece,
      zh: zhPiece,
      zhLines: wrapped.lines,
      zhCompact: wrapped.compact,
      segText: seg.text,
      fullZh: rawZh ?? undefined,
      start: seg.start,
      end: seg.end,
    };
  });

  // 仿 SubCast SubtitleLine：词卡打开时冻结当前画面字幕，防止字幕滚动消失。
  let heldSubtitle: ReturnType<typeof liveSubtitle> = null;
  const displaySubtitle = computed(() => {
    const live = liveSubtitle();
    if (!wordCardVisible()) {
      heldSubtitle = live;
      return live;
    }
    return heldSubtitle ?? live;
  });

  function withStreamTimeout<T>(promise:Promise<T>,videoId:string,ms=35_000):Promise<T>{
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        void sipApi.cancelAiJob({requestId:`yt-stream:${videoId}`}).catch(()=>{});
        reject(new Error("获取视频地址超时，请检查网络或代理"));
      },ms);
      promise.then(
        val=>{clearTimeout(timer);resolve(val);},
        err=>{clearTimeout(timer);reject(err);}
      );
    });
  }

  function scheduleNativeStallWatch(videoId:string,mode:YoutubeStreamMode,req:number){
    clearNativeStallTimer();
    nativeStallTimer=setTimeout(()=>{
      nativeStallTimer=undefined;
      if(req!==playRequestId || paused() || videoMode()!=="native")return;
      if(activeEpisodeDetail()?.episode.videoId!==videoId)return;
      void failoverNativeVideo(videoId,mode);
    },14_000);
  }

  function startNativeWatchdog(videoId:string,req:number){
    clearNativeWatchTimer();
    nativeStuckAt=0;
    nativeNudged=false;
    nativeWatchLastT=currentTime();
    nativeWatchTimer=setInterval(()=>{
      if(req!==playRequestId || videoMode()!=="native" || !videoStreamUrl()){
        clearNativeWatchTimer();
        return;
      }
      if(paused() || resolvingStream()){
        nativeStuckAt=0;
        nativeNudged=false;
        nativeWatchLastT=currentTime();
        return;
      }
      const ct=currentTime();
      if(Math.abs(ct-nativeWatchLastT)>0.2){
        nativeWatchLastT=ct;
        nativeStuckAt=0;
        nativeNudged=false;
        return;
      }
      if(nativeStuckAt===0){
        nativeStuckAt=Date.now();
        return;
      }
      const elapsed=Date.now()-nativeStuckAt;
      if(elapsed>=22_000){
        clearNativeWatchTimer();
        void recoverNativeVideo(videoId);
      }else if(elapsed>=10_000 && !nativeNudged){
        nativeNudged=true;
        videoBuffering.set(true);
        videoRef?.seek(Math.max(0,ct+0.05));
      }
    },2_000);
  }

  function scheduleNativeExpiryRefresh(
    videoId:string,
    mode:YoutubeStreamMode,
    expiresAt:number|undefined,
    req:number
  ){
    clearNativeExpiryTimer();
    if(!expiresAt || !Number.isFinite(expiresAt))return;
    const delay=expiresAt*1000-Date.now()-15*60_000;
    if(delay<=5_000)return;
    nativeExpiryTimer=setTimeout(()=>{
      nativeExpiryTimer=undefined;
      if(req!==playRequestId || videoMode()!=="native")return;
      if(activeEpisodeDetail()?.episode.videoId!==videoId)return;
      void sipApi.resolveVideoStream(videoId,true,mode).then(freshRes=>{
        if(req!==playRequestId || videoMode()!=="native")return;
        if(activeEpisodeDetail()?.episode.videoId!==videoId)return;
        if(paused() && freshRes.url){
          resumeVideo=currentTime();
          videoStreamUrl.set(freshRes.url);
          scheduleNativeExpiryRefresh(videoId,mode,freshRes.expiresAt,req);
        }
      }).catch(()=>{});
    },Math.min(delay,2_000_000_000));
  }

  async function recoverNativeVideo(videoId:string){
    if(activeEpisodeDetail()?.episode.videoId!==videoId)return;
    const curMode=nativeStreamMode();
    const canRefreshSame=
      nativeLoadedOnce &&
      curMode!==null &&
      Date.now()-lastNativeRefreshAt>45_000;
    if(canRefreshSame){
      lastNativeRefreshAt=Date.now();
      await loadNativeVideoStream(videoId,curMode,true);
      return;
    }
    await failoverNativeVideo(videoId,curMode);
  }

  async function failoverNativeVideo(videoId:string,failedMode?:YoutubeStreamMode|null){
    const curMode=failedMode!==undefined?failedMode:nativeStreamMode();
    const next = isBiliVideoId(videoId)
      ? null
      : isTedVideoId(videoId)
        ? (curMode === "mp4" ? null : "mp4")
        : nextNativeStreamMode(curMode);
    if(next){
      await loadNativeVideoStream(videoId,next,true);
      return;
    }
    if(!embedFallbackAttempted && isValidYoutubeId(videoId) && !sessionEmbedBlocked.has(videoId)){
      embedFallbackAttempted=true;
      switchToEmbedMode("原生流播放受限，已自动切换为 YouTube 官方播放器");
      return;
    }
    clearAllMediaTimers();
    resolvingStream.set(false);
    videoBuffering.set(false);
    paused.set(true);
    videoStreamUrl.set(null);
    nativeStreamMode.set(null);
    const msg = "视频无法播放：请检查网络或代理设置后重试";
    nativeVideoError.set(msg);
    notify(msg,"error");
  }

  async function loadNativeVideoStream(
    videoId:string,
    startMode?:YoutubeStreamMode,
    fresh=false
  ){
    if(!startMode && preferEmbedFor(videoId)){
      switchToEmbedMode();
      return;
    }
    const mode = isBiliVideoId(videoId) ? "mp4" : (startMode ?? "native-hls");
    const req=++playRequestId;
    clearAllMediaTimers();
    playAnchorSec=currentTime();
    videoMode.set("native");
    nativeStreamMode.set(mode);
    nativeLoadedOnce=false;
    embedError.set(null);
    nativeAuthRequired.set(false);
    embedReady.set(false);
    paused.set(false);
    resolvingStream.set(true);
    videoBuffering.set(true);
    try{
      const res=await withStreamTimeout(sipApi.resolveVideoStream(videoId,fresh,mode),videoId);
      if(req!==playRequestId)return;
      resumeVideo=currentTime();
      videoStreamUrl.set(res.url);
      if(res.duration && res.duration>0)duration.set(res.duration);
      scheduleNativeStallWatch(videoId,mode,req);
      scheduleNativeExpiryRefresh(videoId,mode,res.expiresAt,req);
    }catch(err){
      if(req!==playRequestId)return;
      clearAllMediaTimers();
      if(isYoutubeBotCheckError(err)){
        if(!embedFallbackAttempted && isValidYoutubeId(videoId) && !sessionEmbedBlocked.has(videoId)){
          embedFallbackAttempted=true;
          switchToEmbedMode("已切换为 YouTube 官方播放器播放");
          return;
        }
        resolvingStream.set(false);
        videoBuffering.set(false);
        paused.set(true);
        nativeAuthRequired.set(true);
        notify("YouTube 要求验证登录，请点击「登录 YouTube 并重试」或在浏览器打开","error");
        return;
      }
      const next=nextNativeStreamMode(mode);
      if(next){
        await loadNativeVideoStream(videoId,next,true);
        return;
      }
      await failoverNativeVideo(videoId,mode);
    }finally{
      if(req===playRequestId){
        resolvingStream.set(false);
      }
    }
  }

  function ensureAudioPlayer(audioUrl: string): AudioPlayer {
    if (!audioPlayer) {
      audioPlayer = new AudioPlayer(audioUrl, { rate: rate(),volume:level() });
      if(currentTime()>0)audioPlayer.seek(currentTime());
      const owner=audioPlayer;
      audioPlayer.on("load", (l) => {
        if(owner!==audioPlayer)return;
        if (Number.isFinite(l.duration) && l.duration > 0) duration.set(l.duration);
      });
      audioPlayer.on("buffer", (b) => {
        if(owner!==audioPlayer)return;
        if (paused()) {
          audioBuffering.set(false);
          if (owner.state === "playing") owner.pause();
          return;
        }
        audioBuffering.set(b.buffering);
      });
      audioPlayer.on("progress", (p) => {
        if(owner!==audioPlayer)return;
        if (paused()) {
          audioBuffering.set(false);
          if (owner.state === "playing") owner.pause();
          return;
        }
        const prev = currentTime();
        currentTime.set(p.currentTime);
        listening.progress(p.currentTime,activeSegmentIndex());
        persistPosition();
        if (Number.isFinite(p.duration) && p.duration > 0) duration.set(p.duration);
        if (
          Math.abs(p.currentTime - playAnchorSec) >= 0.04 ||
          p.currentTime > prev + 0.01 ||
          audioPlayer?.state === "playing"
        ) {
          audioBuffering.set(false);
        }
      });
      audioPlayer.on("end", () => {
        if(owner!==audioPlayer)return;
        audioBuffering.set(false);
        paused.set(true);
        persistPosition(true, true);
        listening.end();
      });
      audioPlayer.on("error", (err) => {
        if(owner!==audioPlayer)return;
        audioBuffering.set(false);
        paused.set(true);
        const msg = `音频播放失败：${err.message ?? err.code}`;
        disposeAudio();
        audioError.set(msg);
        notify(msg, "error");
      });
    }
    return audioPlayer;
  }

  function playableAudio(url:string){
    const path=activeEpisodeDetail()?.study?.audioPath;
    return path ? toFileUrl(path) : url;
  }

  function togglePlay() {
    const ep = activeEpisodeDetail()?.episode;
    if (!ep) return;
    clearHandoffAutoPlayTimer();
    listening.cancelResume();
    if (paused() && isGlobalEpisodeActive()) {
      stopGlobalEpisode();
    }
    if (ep.videoId && videoMode() === "embed") {
      if (embedError()) {
        embedError.set(null);
        embedReady.set(false);
        embedStarted = false;
        embedStartSec.set(Math.floor(currentTime()));
        videoBuffering.set(true);
        paused.set(false);
        startEmbedTimers(ep.videoId);
        embedReloadNonce.update((n) => n + 1);
        return;
      }
      if (!embedReady()) {
        if (!paused()) {
          clearEmbedTimers();
          videoBuffering.set(false);
          paused.set(true);
          videoMode.set("native");
        } else {
          switchToEmbedMode();
        }
        return;
      }
      if (paused()) {
        videoBuffering.set(true);
        paused.set(false);
        sendEmbedCmd({ type: "play" });
      } else {
        videoBuffering.set(false);
        paused.set(true);
        sendEmbedCmd({ type: "pause" });
      }
      return;
    }
    if(paused() && duration()>0 && currentTime()>=duration()-0.05){
      currentTime.set(0);
      if(videoStreamUrl())videoRef?.seek(0);
      else audioPlayer?.seek(0);
    }

    // Clicking while resolving or buffering cancels cleanly (Spotify/SubCast best practice)
    if (!paused() && (resolvingStream() || audioBuffering() || videoBuffering())) {
      playRequestId++;
      clearAllMediaTimers();
      if (ep.videoId && resolvingStream()) {
        void sipApi.cancelAiJob({ requestId: `yt-stream:${ep.videoId}` }).catch(() => {});
      }
      resolvingStream.set(false);
      audioBuffering.set(false);
      videoBuffering.set(false);
      paused.set(true);
      audioPlayer?.pause();
      return;
    }

    if (videoStreamUrl()) {
      if (paused()) {
        playAnchorSec = currentTime();
        videoBuffering.set(true);
        paused.set(false);
      } else {
        videoBuffering.set(false);
        paused.set(true);
      }
      return;
    }
    if (ep.videoId) {
      if (preferEmbedFor(ep.videoId)) switchToEmbedMode();
      else void loadNativeVideoStream(ep.videoId);
      return;
    }
    if (ep.audioUrl) {
      const p = ensureAudioPlayer(playableAudio(ep.audioUrl));
      if (paused()) {
        const req = ++playRequestId;
        playAnchorSec = currentTime();
        audioError.set(null);
        paused.set(false);
        audioBuffering.set(true);
        void p
          .play()
          .then(() => {
            if (req !== playRequestId) {
              if (paused() && p === audioPlayer) p.pause();
              return;
            }
            if (paused()) {
              if (p === audioPlayer) p.pause();
              return;
            }
            if (p.state === "playing" && currentTime() > playAnchorSec + 0.02) {
              audioBuffering.set(false);
            }
          })
          .catch((err) => {
            if (req === playRequestId) {
              audioBuffering.set(false);
              paused.set(true);
              const msg = `音频无法播放：${String(err ?? "未知错误").replace(/^Error:\s*/i, "")}`;
              disposeAudio();
              audioError.set(msg);
              notify(msg, "error");
            }
          });
      } else {
        playRequestId++;
        audioBuffering.set(false);
        p.pause();
        paused.set(true);
      }
      return;
    }
    notify("该单集暂无可播放的音频或视频地址", "error");
  }

  function seekTo(seconds: number) {
    clearHandoffAutoPlayTimer();
    const dur = duration();
    const sec = Math.max(0, dur > 0 ? Math.min(dur, seconds) : seconds);
    currentTime.set(sec);playhead.set(sec);
    playAnchorSec = sec;
    if (dur > 0 && (sec >= dur * 0.95 || (dur > 300 && dur - sec <= 90))) {
      persistPosition(true);
    }
    const ep = activeEpisodeDetail()?.episode;
    if (ep?.videoId && videoMode() === "embed") {
      if (embedReady()) {
        videoBuffering.set(true);
        paused.set(false);
        sendEmbedCmd({ type: "seek", seconds: sec });
        sendEmbedCmd({ type: "play" });
      } else {
        embedStartSec.set(Math.floor(sec));
      }
      return;
    }
    if (videoStreamUrl() && videoRef) {
      videoBuffering.set(true);
      videoRef.seek(sec);
      paused.set(false);
      return;
    }
    if (ep?.videoId) {
      if (preferEmbedFor(ep.videoId)) switchToEmbedMode();
      else void loadNativeVideoStream(ep.videoId);
      return;
    }
    if (ep?.audioUrl) {
      const p = ensureAudioPlayer(playableAudio(ep.audioUrl));
      const req = ++playRequestId;
      audioBuffering.set(true);
      paused.set(false);
      p.seek(sec);
      void p
        .play()
        .then(() => {
          if (req !== playRequestId) {
            if (paused() && p === audioPlayer) p.pause();
            return;
          }
          if (paused()) {
            if (p === audioPlayer) p.pause();
            return;
          }
          if (p.state === "playing") {
            audioBuffering.set(false);
          }
        })
        .catch((err) => {
          if (req === playRequestId && p === audioPlayer) {
            audioBuffering.set(false);
            paused.set(true);
            const msg = `音频跳转失败：${String(err ?? "未知错误").replace(/^Error:\s*/i, "")}`;
            disposeAudio();
            audioError.set(msg);
            notify(msg, "error");
          }
        });
    }
  }

  function changeSpeed(next:number){
    const effective = videoMode()==="embed" ? Math.min(2, next) : next;
    rate.set(effective);
    if(audioPlayer)audioPlayer.rate=effective;
    if(videoMode()==="embed")sendEmbedCmd({type:"setRate",rate:effective});
    void updateSipTypography({showRates:{...sipSettings().showRates,[rateKey()]:effective}});
  }

  function copyFullTranscript() {
    const det = activeEpisodeDetail();
    const segs = det?.transcript?.segments;
    if (!det || !segs?.length) return;
    const lines = segs.map((s, i) => {
      const z = det.zh?.[i];
      const ts = formatDuration(s.start);
      return z ? `[${ts}] ${z}\n${s.text}` : `[${ts}] ${s.text}`;
    });
    void Clipboard.write({ text: `# ${det.episode.title}\n\n${lines.join("\n\n")}` });
    notify("已复制完整双语逐字稿");
  }

  function fallbackFromEmbed(vid:string|null|undefined,message:string){
    clearEmbedTimers();
    embedReady.set(false);
    videoBuffering.set(false);
    if(vid && !embedFallbackAttempted){
      embedFallbackAttempted=true;
      sessionPreferNative.add(vid);
      notify(`${message}，正在切换原生直连流…`);
      void loadNativeVideoStream(vid,"native-hls",false);
      return;
    }
    paused.set(true);
    embedError.set(message);
  }

  function handleEmbedMessage(raw: string) {
    const msg = parseYoutubeEmbedMessage(raw);
    if (!msg) return;
    const vid = activeEpisodeDetail()?.episode.videoId;
    if (msg.type === "ready") {
      embedReady.set(true);
      embedError.set(null);
      if (msg.duration > 0) duration.set(msg.duration);
      sendEmbedCmd({ type: "setRate", rate: Math.min(2, rate()) });
      sendEmbedCmd({ type: "setVolume", volume: level(), muted: muted() });
      if (!paused()) {
        sendEmbedCmd({ type: "play" });
      } else {
        videoBuffering.set(false);
      }
      return;
    }
    if (msg.type === "surface-click") {
      surface.press(1);
      return;
    }
    if (msg.type === "surface-dblclick") {
      surface.press(2);
      return;
    }
    if (msg.type === "surface-move") {
      surface.wake();
      return;
    }
    if (msg.type === "key") {
      switch (msg.key) {
        case " ":
          playerAction("toggle");
          break;
        case "f":
        case "F":
          playerAction("full");
          break;
        case "Escape":
          playerAction("exit");
          break;
        case "ArrowLeft":
          playerAction("shortBack");
          break;
        case "ArrowRight":
          playerAction("shortForward");
          break;
        case "m":
        case "M":
          playerAction("mute");
          break;
        case "c":
        case "C":
          playerAction("captions");
          break;
      }
      return;
    }
    if (msg.type === "state") {
      if (msg.duration > 0) duration.set(msg.duration);
      if (msg.currentTime > 0) {
        currentTime.set(msg.currentTime);
        playhead.set(msg.currentTime);
      }
      if (embedBufferTimer !== undefined) {
        clearTimeout(embedBufferTimer);
        embedBufferTimer = undefined;
      }
      if (msg.state === 1) {
        embedStarted = true;
        clearEmbedTimers();
        paused.set(false);
        videoBuffering.set(false);
      } else if (msg.state === 2) {
        embedStarted = true;
        clearEmbedTimers();
        paused.set(true);
        videoBuffering.set(false);
        persistPosition(true);
      } else if (msg.state === 3) {
        embedStarted = true;
        if (embedStartTimer !== undefined) {
          clearTimeout(embedStartTimer);
          embedStartTimer = undefined;
        }
        if (embedWarmTimer !== undefined) {
          clearTimeout(embedWarmTimer);
          embedWarmTimer = undefined;
        }
        videoBuffering.set(true);
        if (vid && !paused()) {
          embedBufferTimer = setTimeout(() => {
            embedBufferTimer = undefined;
            if (videoMode() !== "embed" || paused() || !videoBuffering()) return;
            if (activeEpisodeDetail()?.episode.videoId !== vid) return;
            markEmbedUnreachable(true);
            fallbackFromEmbed(vid, "YouTube 官方播放器缓冲超时");
          }, 20_000);
        }
      } else if (msg.state === 0) {
        clearEmbedTimers();
        paused.set(true);
        videoBuffering.set(false);
        persistPosition(true, true);
        listening.end();
      }
      return;
    }
    if (msg.type === "time") {
      embedStarted = true;
      clearEmbedTimers();
      currentTime.set(msg.currentTime);
      listening.progress(msg.currentTime, activeSegmentIndex());
      persistPosition();
      if (msg.duration > 0) duration.set(msg.duration);
      if (!paused()) videoBuffering.set(false);
      return;
    }
    if (msg.type === "error") {
      if (vid && (msg.code === 101 || msg.code === 150 || msg.code === 152 || msg.code === 153)) {
        sessionEmbedBlocked.add(vid);
      }
      if (msg.code === "timeout" || msg.code === "api-load") {
        markEmbedUnreachable(msg.code === "api-load");
      }
      fallbackFromEmbed(vid, youtubeErrorMessage(msg.code));
    }
  }

  /** Renders live bilingual subtitle overlay directly over the bottom of the video frame (SubCast-style clickable words) */
  function InVideoSubtitleOverlay() {
    const subLook = () => companionPrefs().subtitleLook ?? "box";
    const zhHex = () => normalizeSubColor(companionPrefs().subtitleZhColor) ?? "#ffffff";
    const origHex = () =>
      normalizeSubColor(companionPrefs().subtitleOrigColor) ??
      (zhFirst() && Boolean(displaySubtitle()?.zh) ? "rgba(255, 255, 255, 0.82)" : "#ffffff");
    const outlineShadow = () =>
      subLook() === "outline" ? "0 1px 4px rgba(0,0,0,0.92), 0 0 8px rgba(0,0,0,0.75)" : undefined;

    const renderZhBlock = () => {
      const sub = displaySubtitle();
      if (!sub || !sub.zhLines.length) return null;
      const baseSz = zhFirst()
        ? (mediaFullscreen() ? subFontSize() + 6 : subFontSize())
        : (mediaFullscreen() ? subFontSize() + 4 : Math.max(12, subFontSize() - 1));
      const sz = sub.zhCompact ? Math.max(11, baseSz - 2) : baseSz;
      return (
        <View class="items-center" style={{ pointerEvents: "none" }}>
          <Each of={sub.zhLines}>
            {(line) => (
              <Text
                class="font-medium text-center"
                style={{
                  color: zhHex(),
                  fontSize: sz,
                  lineHeight: Math.round(sz * 1.42),
                  fontFamily: activeFontFamily(),
                  textShadow: outlineShadow(),
                }}
              >
                {line()}
              </Text>
            )}
          </Each>
        </View>
      );
    };

    return (
      <If when={videoOverlayOn() && Boolean(displaySubtitle())}>
        <View
          class="absolute left-4 right-4 items-center"
          style={{
            pointerEvents: "box-none",
            bottom: mediaFullscreen()
              ? surface.visible()
                ? 84
                : 34
              : 14,
            zIndex: 12,
          }}
        >
          <If
            when={displaySubtitle()?.inGap}
            else={
              <View
                class={subLook() === "box" ? "rounded-xl px-4 py-2 items-center gap-0.5" : "px-3 py-1 items-center gap-0.5"}
                style={{
                  pointerEvents: "auto",
                  backgroundColor: subLook() === "box" ? "rgba(12, 11, 10, 0.78)" : "transparent",
                  maxWidth: mediaFullscreen() ? 920 : 720,
                }}
              >
                <If when={zhFirst() && subMode() !== "en" && Boolean(displaySubtitle()?.zh)}>
                  {renderZhBlock()}
                </If>
                <If when={(subMode() !== "zh" || !displaySubtitle()?.zh) && Boolean(displaySubtitle()?.orig)}>
                  {(() => {
                    const origTxt = () => displaySubtitle()?.orig ?? "";
                    const isEn = () => isNonChineseText(origTxt());
                    const finalOrigSize = () => {
                      const sub = displaySubtitle();
                      const base =
                        zhFirst() && Boolean(sub?.zh)
                          ? mediaFullscreen()
                            ? subFontSize() + 2
                            : Math.max(12, subFontSize() - 2)
                          : mediaFullscreen()
                            ? subFontSize() + 5
                            : subFontSize();
                      return isEn()
                        ? resolveEnglishFontSize(base, sipSettings().englishFontSizeOffset, 11, 38)
                        : base;
                    };
                    const lineHeight = () => Math.round(finalOrigSize() * 1.4);
                    const fontFamily = () => (isEn() ? activeEnglishFontFamily() : activeFontFamily());
                    const fontWeight = () => (zhFirst() && Boolean(displaySubtitle()?.zh) ? "400" : "500") as "400" | "500";
                    const canClickWords = () =>
                      wordCardsEnabled() && Boolean(activeEpisodeDetail()?.episode) && /[A-Za-z]/.test(origTxt());
                    const wordSrc = (): WordSource => {
                      const sub = displaySubtitle();
                      const detail = activeEpisodeDetail()!;
                      const ep = detail.episode;
                      return {
                        sentence: sub?.segText || origTxt(),
                        sentenceZh: sub?.fullZh,
                        episodeId: ep.id,
                        episodeTitle: ep.title,
                        showTitle: detail.show?.title || ep.showTitle || "",
                        start: sub?.start ?? 0,
                        end: sub?.end ?? 0,
                      };
                    };
                    return (
                      <If
                        when={canClickWords()}
                        else={
                          <Text
                            class={
                              zhFirst() && Boolean(displaySubtitle()?.zh)
                                ? "text-center"
                                : "font-medium text-center"
                            }
                            style={{
                              color: origHex(),
                              fontFamily: fontFamily(),
                              fontSize: finalOrigSize(),
                              lineHeight: lineHeight(),
                              textShadow: outlineShadow(),
                            }}
                          >
                            {origTxt()}
                          </Text>
                        }
                      >
                        <LookupSentence
                          testID="video-subtitle-words"
                          text={origTxt()}
                          source={wordSrc()}
                          selectable={false}
                          fontSize={finalOrigSize()}
                          lineHeight={lineHeight()}
                          fontWeight={fontWeight()}
                          family={fontFamily()}
                          color={origHex()}
                          textAlign="center"
                          textShadow={outlineShadow()}
                        />
                      </If>
                    );
                  })()}
                </If>
                <If when={!zhFirst() && subMode() !== "en" && Boolean(displaySubtitle()?.zh)}>
                  {renderZhBlock()}
                </If>
              </View>
            }
          >
            <View
              class="rounded-full px-3.5 py-1 flex-row items-center gap-1.5"
              style={{ pointerEvents: "none", backgroundColor: "rgba(12, 11, 10, 0.72)" }}
            >
              <SipSpinner size={11} color="#F59E56" trackColor="rgba(255,255,255,0.22)" />
              <Text class="text-[12px] text-white/90">识别中…</Text>
            </View>
          </If>
        </View>
      </If>
    );
  }

  /** SubCast-style transport & scrub bar (works standalone for video, embedded inside Audio Card, or in Cinema Fullscreen) */
  function TransportBar(tProps: { cinema?: boolean; embedded?: boolean }) {
    const det = activeEpisodeDetail;
    const isVideo = () => Boolean(det()?.episode.videoId);
    const narrow=()=>scrubWidth()<(isVideo()?420:hasAudioCaptions()?375:315);
    const pct = () =>
      duration() > 0 ? Math.min(100, Math.max(0, (currentTime() / duration()) * 100)) : 0;

    return (
      <View
        class={
          tProps.cinema
            ? "px-6 py-3.5 gap-2.5 overflow-hidden"
            : tProps.embedded
              ? "pt-2 border-t border-[#ECEAE5]/90 dark:border-[#262522] gap-2 overflow-hidden"
              : "rounded-xl border border-border bg-sidebar px-3.5 py-2.5 gap-2 overflow-hidden"
        }
        style={tProps.cinema ? { backgroundColor: "rgba(12, 11, 10, 0.88)" } : undefined}
      >
        <If when={narrow()}>
          <Text class={tProps.cinema ? "text-[11px] font-mono text-white/80" : "text-[11px] font-mono text-muted-foreground"}>{formatClock(dragTime()??currentTime())} / {formatClock(duration())}</Text>
        </If>
        <SeekBar cinema={tProps.cinema} fraction={()=>pct()/100} disabled={()=>duration()<=0} resize={w=>scrubWidth.set(w)}
          drag={f=>{dragTime.set(f===null?null:f*duration());surface.interacting.set(f!==null);}}
          seek={f=>{if(duration()>0)listening.jump(f*duration());}}/>

        <View class="flex-row items-center justify-between gap-2 overflow-hidden">
          <View class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden">
            <View
              testID="media-play-toggle"
              onPress={togglePlay}
              role="button"
              accessibilityLabel={isActuallyPlaying() ? "暂停播放" : "开始播放"}
              style={{ flexShrink: 0, cursor: "pointer" }}
              class={
                tProps.cinema
                  ? "w-8 h-8 rounded-full bg-white items-center justify-center hover:opacity-90 active:opacity-80"
                  : "w-8 h-8 rounded-full bg-primary items-center justify-center hover:opacity-90 active:opacity-80"
              }
            >
              <If
                when={isPlaybackLoading()}
                else={
                  <Ico
                    icon={isActuallyPlaying() ? Pause : Play}
                    size={13}
                    class={tProps.cinema ? "text-[#14161A]" : "text-primary-foreground"}
                  />
                }
              >
                <SipSpinner
                  size={14}
                  color={tProps.cinema ? "#181715" : activeThemePalette(colorScheme()).btnFg}
                  trackColor={tProps.cinema ? "rgba(24,23,21,0.18)" : "rgba(128,128,128,0.28)"}
                />
              </If>
            </View>
            <View
              onPress={() => listening.jump(currentTime() - 15)}
              role="button"
              accessibilityLabel="后退 15 秒"
              tooltip={<SipTooltip label="后退 15 秒" placement="top" />}
              style={{ flexShrink: 0, cursor: "pointer" }}
              class={tProps.cinema ? "flex-row items-center gap-0.5 px-1 py-1 rounded-md hover:bg-white/10 active:opacity-75" : "flex-row items-center gap-0.5 px-1 py-1 rounded-md hover:bg-accent/60 active:opacity-75"}
            >
              <Ico
                icon={RotateCcw}
                size={12}
                class={tProps.cinema ? "text-white/80" : "text-muted-foreground"}
              />
              <Text
                class={
                  tProps.cinema
                    ? "text-[11px] font-mono text-white/80"
                    : "text-[11px] font-mono text-muted-foreground"
                }
              >
                15
              </Text>
            </View>
            <View
              onPress={() => listening.jump(currentTime() + 30)}
              role="button"
              accessibilityLabel="前进 30 秒"
              tooltip={<SipTooltip label="前进 30 秒" placement="top" />}
              style={{ flexShrink: 0, cursor: "pointer" }}
              class={tProps.cinema ? "flex-row items-center gap-0.5 px-1 py-1 rounded-md hover:bg-white/10 active:opacity-75" : "flex-row items-center gap-0.5 px-1 py-1 rounded-md hover:bg-accent/60 active:opacity-75"}
            >
              <Text
                class={
                  tProps.cinema
                    ? "text-[11px] font-mono text-white/80"
                    : "text-[11px] font-mono text-muted-foreground"
                }
              >
                30
              </Text>
              <Ico
                icon={RotateCw}
                size={12}
                class={tProps.cinema ? "text-white/80" : "text-muted-foreground"}
              />
            </View>
            <If when={!narrow()}>
              <Text
                class={
                  tProps.cinema
                    ? "line-clamp-1 text-[11px] font-mono text-white/80 pl-0.5"
                    : "line-clamp-1 text-[11px] font-mono text-muted-foreground pl-0.5"
                }
                style={{ fontVariant: ["tabular-nums"] }}
              >
                {formatClock(dragTime() ?? currentTime())} / {formatClock(duration())}
              </Text>
            </If>
            <If when={isPlaybackLoading() && scrubWidth() > 300}>
              <Text
                class={
                  tProps.cinema
                    ? "line-clamp-1 text-[11px] font-medium text-[#FFA45C] pl-0.5"
                    : "line-clamp-1 text-[11px] font-medium text-sip-accent pl-0.5"
                }
              >
                {resolvingStream() ? "解析视频流…" : "缓冲中…"}
              </Text>
            </If>
            <If when={isActuallyPlaying() && scrubWidth() >= 515}>
              <View class="pl-0.5" style={{ flexShrink: 0 }}>
                <SipLiveEq playing={() => isActuallyPlaying()} light={tProps.cinema} />
              </View>
            </If>
          </View>

          <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
            <If when={!isVideo() || videoMode()!=="embed" || embedReady()}>
              <If when={scrubWidth()>360 || !isVideo()}>
                <VolumeMenu level={level} toggle={toggleMute} cinema={tProps.cinema}/>
              </If>
              <RateMenu rate={rate} change={changeSpeed} cinema={tProps.cinema} onOpen={v=>surface.interacting.set(v)}/>
            </If>

            <If when={hasAudioCaptions()}>
              <View testID="audio-subtitle-toggle" role="button"
                accessibilityLabel={audioCaptionAction()} accessibilityState={{ selected: audioCaptionsOn() }}
                tooltip={<SipTooltip label={audioCaptionAction} placement="top" />}
                style={{ cursor: "pointer", width: 28, height: 26 }}
                class={audioCaptionsOn()
                  ? "rounded-md items-center justify-center bg-sip-dot/12 active:opacity-75"
                  : "rounded-md items-center justify-center hover:bg-accent active:opacity-75"}
                onPress={() => void updateSipTypography({ audioSubtitles: !audioCaptionsOn() })}>
                <Ico icon={Subtitles} size={16} class={audioCaptionsOn() ? "text-sip-accent" : "text-muted-foreground"} />
              </View>
            </If>
            <If when={isVideo()}>
              <View
                onPress={() =>
                  void updateSipTypography({ videoSubtitleOverlay: !videoOverlayOn() })
                }
                role="button"
                style={{ cursor: "pointer", height: 26 }}
                class={
                  videoOverlayOn()
                    ? "flex-row items-center justify-center rounded-md bg-sip-dot/12 border border-sip-dot/30 px-2 active:opacity-75"
                    : tProps.cinema
                      ? "flex-row items-center justify-center rounded-md border border-white/20 px-2 hover:bg-white/10 active:opacity-75"
                      : "flex-row items-center justify-center rounded-md border border-border bg-card px-2 hover:bg-accent active:opacity-75"
                }
              >
                <Text
                  class={
                    videoOverlayOn()
                      ? tProps.cinema
                        ? "text-[11px] font-medium text-[#FFA45C]"
                        : "text-[11px] font-medium text-sip-accent"
                      : tProps.cinema
                        ? "text-[11px] font-medium text-white/80"
                        : "text-[11px] font-medium text-muted-foreground"
                  }
                >
                  {narrow()?"字幕":subMode()==="zh"?"中文字幕":subMode()==="en"?"原文字幕":"双语字幕"}
                </Text>
              </View>

              <View
                ref={styleMenuAnchor.ref}
                testID="video-subtitle-style-btn"
                onPress={() => {
                  const next = !styleMenuOpen();
                  styleMenuOpen.set(next);
                  surface.interacting.set(next);
                }}
                role="button"
                tooltip={<SipTooltip label="字幕颜色与样式" placement="top" disabled={styleMenuOpen} />}
                style={{ cursor: "pointer", width: 26, height: 26 }}
                class={
                  styleMenuOpen()
                    ? tProps.cinema
                      ? "items-center justify-center rounded-md bg-white/20 active:opacity-75"
                      : "items-center justify-center rounded-md bg-muted border border-border active:opacity-75"
                    : tProps.cinema
                      ? "items-center justify-center rounded-md border border-white/20 hover:bg-white/10 active:opacity-75"
                      : "items-center justify-center rounded-md border border-border bg-card hover:bg-accent active:opacity-75"
                }
              >
                <Ico
                  icon={Palette}
                  size={12}
                  class={tProps.cinema ? "text-white/90" : "text-muted-foreground"}
                />
              </View>

              <View
                onPress={() => setFullscreen(!mediaFullscreen())}
                role="button"
                style={{ cursor: "pointer", height: 26 }}
                class={
                  tProps.cinema
                    ? "flex-row items-center justify-center gap-1 rounded-md bg-white/15 hover:bg-white/25 px-2 active:opacity-75"
                    : "flex-row items-center justify-center gap-1 rounded-md border border-border bg-card hover:bg-accent px-2 active:opacity-75"
                }
              >
                <Ico
                  icon={mediaFullscreen() ? Minimize2 : Maximize2}
                  size={12}
                  class={tProps.cinema ? "text-white" : "text-muted-foreground"}
                />
                <Text
                  class={
                    tProps.cinema
                      ? "text-[11px] font-medium text-white"
                      : "text-[11px] text-muted-foreground"
                  }
                >
                  {mediaFullscreen() ? "退出全屏" : "全屏"}
                </Text>
              </View>
            </If>
          </View>
        </View>
      </View>
    );
  }

  /** Renders the single mounted Video / Audio surface so Fullscreen never reloads the stream */
  function MediaStageBox() {
    const det = activeEpisodeDetail;
    const isVideo = () => Boolean(det()?.episode.videoId);
    const posterUrl = () =>
      det()?.episode.cover ||
      (det()?.episode.videoId ? `https://i.ytimg.com/vi/${det()!.episode.videoId}/hqdefault.jpg` : "");

    return (
      <If
        when={isVideo()}
        else={
          /* Zero-Jitter Responsive 2-Row Apple Podcasts / SubCast Audio Player Card */
          <View
            onContextMenu={(e) => {
              const d = det();
              if (!d) return;
              showEpisodeMediaContextMenu(
                {
                  episode: d.episode,
                  localMeta: d.localMeta,
                  currentTimeSec: currentTime(),
                  onRevealLocal: () => void revealLocalMediaById(d.episode.id),
                },
                e.pagePosition
              );
            }}
            class="rounded-2xl border border-border bg-sidebar p-4 flex-col gap-3 overflow-hidden"
          >
            <View class="flex-row items-center gap-3.5 overflow-hidden">
              <View
                onPress={togglePlay}
                role="button"
                class="rounded-xl overflow-hidden bg-[#181715] items-center justify-center relative active:opacity-85"
                style={{ width: 64, height: 64, flexShrink: 0, cursor: "pointer" }}
              >
                <If
                  when={Boolean(posterUrl())}
                  else={<Ico icon={Headphones} size={24} class="text-white/75" />}
                >
                  <Image src={posterUrl()} class="w-full h-full object-cover" />
                </If>
                <View class="absolute inset-0 bg-black/25 items-center justify-center">
                  <View class="w-7 h-7 rounded-full bg-white/95 items-center justify-center">
                    <If
                      when={isPlaybackLoading()}
                      else={
                        <Ico
                          icon={isActuallyPlaying() ? Pause : Play}
                          size={12}
                          class="text-[#14161A]"
                        />
                      }
                    >
                      <SipSpinner size={13} color="#181715" trackColor="rgba(24,23,21,0.18)" />
                    </If>
                  </View>
                </View>
              </View>
              <View class="flex-1 min-w-0 overflow-hidden flex-col gap-0.5">
                <View class="flex-row items-center gap-1.5 overflow-hidden">
                  <Text class="flex-1 min-w-0 line-clamp-1 text-[11.5px] font-medium text-muted-foreground">
                    {det()?.show?.title || det()?.episode.showTitle || "播客"}
                  </Text>
                  <If when={Boolean(det()?.episode.published)}>
                    <Text class="text-[11px] text-muted-foreground" style={{ flexShrink: 0 }}>
                      · {formatRelativeTime(det()?.episode.published)}
                    </Text>
                  </If>
                </View>
                <Text class="line-clamp-1 text-[15px] font-semibold text-foreground">
                  {episodeTitleZh() || det()?.episode.title}
                </Text>
                <If when={Boolean(episodeTitleZh())}>
                  <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                    {det()?.episode.title}
                  </Text>
                </If>
              </View>
            </View>
            <TransportBar embedded />
          </View>
        }
      >
        {/* 全屏只改变布局，保留同一个原生播放器。 */}
        <View testID="video-frame" onMouseMove={surface.wake}
          onContextMenu={(e) => {
            const d = det();
            if (!d) return;
            showEpisodeMediaContextMenu(
              {
                episode: d.episode,
                localMeta: d.localMeta,
                currentTimeSec: currentTime(),
                onRevealLocal: () => void revealLocalMediaById(d.episode.id),
              },
              e.pagePosition
            );
          }}
          class={
            mediaFullscreen()
              ? "flex-1 bg-[#090908] relative overflow-hidden"
              : "w-full rounded-xl overflow-hidden bg-[#0E0D0C] relative"
          }
          style={mediaFullscreen() ? undefined : { aspectRatio: 16 / 9 }}
        >
          <If
            when={videoMode() === "native"}
            else={
              <View class="w-full h-full relative">
                <If
                  when={Boolean(bookServer()?.baseUrl)}
                  else={
                    <WebView
                      ref={(r) => {
                        embedWebViewRef = r;
                      }}
                      html={buildYoutubeEmbedHtml(
                        det()!.episode.videoId!,
                        embedStartSec(),
                        true,
                        untracked(() => rate())
                      )}
                      baseUrl={YOUTUBE_EMBED_FALLBACK_ORIGIN}
                      onMessage={(e) => handleEmbedMessage(e.data)}
                      onError={() => {
                        markEmbedUnreachable(true);
                        fallbackFromEmbed(det()?.episode.videoId, "无法加载 YouTube 播放器");
                      }}
                      class="w-full h-full"
                    />
                  }
                >
                  <WebView
                    ref={(r) => {
                      embedWebViewRef = r;
                    }}
                    src={`${buildYoutubeEmbedUrl(
                      bookServer()!.baseUrl,
                      det()!.episode.videoId!,
                      embedStartSec(),
                      true,
                      untracked(() => rate())
                    )}&r=${embedReloadNonce()}`}
                    onMessage={(e) => handleEmbedMessage(e.data)}
                    onError={() => {
                      markEmbedUnreachable(true);
                      fallbackFromEmbed(det()?.episode.videoId, "无法加载 YouTube 播放器");
                    }}
                    class="w-full h-full"
                  />
                </If>
                <If when={!embedReady() && !embedError() && !paused()}>
                  <View
                    class="pointer-events-none absolute inset-0 items-center justify-center gap-2.5"
                    style={{ backgroundColor: "rgba(12, 11, 10, 0.45)", zIndex: 11 }}
                  >
                    <View
                      class="w-12 h-12 rounded-full items-center justify-center"
                      style={{ backgroundColor: "rgba(18, 17, 16, 0.78)" }}
                    >
                      <SipSpinner
                        size={22}
                        color="#FFFFFF"
                        trackColor="rgba(255,255,255,0.22)"
                        strokeWidth={2.4}
                      />
                    </View>
                    <Text class="text-[12px] font-medium text-white/90">
                      正在连接 YouTube 播放器…
                    </Text>
                  </View>
                </If>
                <If when={Boolean(embedError())}>
                  {(errMsg) => (
                    <View
                      class="absolute inset-0 items-center justify-center px-6 gap-3"
                      style={{ backgroundColor: "rgba(12, 11, 10, 0.92)", zIndex: 13 }}
                    >
                      <Text class="text-[13.5px] font-medium text-white text-center">
                        {errMsg()}
                      </Text>
                      <View class="flex-row flex-wrap items-center justify-center gap-2">
                        <View
                          onPress={() => {
                            embedError.set(null);
                            embedReady.set(false);
                            embedStarted = false;
                            embedFallbackAttempted = false;
                            embedStartSec.set(Math.floor(currentTime()));
                            videoBuffering.set(true);
                            paused.set(false);
                            const vid = det()?.episode.videoId;
                            if (vid) startEmbedTimers(vid);
                            embedReloadNonce.update((n) => n + 1);
                          }}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="rounded-lg bg-white px-3 py-1.5 hover:opacity-90 active:opacity-75"
                        >
                          <Text class="text-[12px] font-medium text-[#14161A]">重试播放器</Text>
                        </View>
                        <View
                          onPress={() => {
                            const vid = det()?.episode.videoId;
                            if (vid) {
                              sessionPreferNative.add(vid);
                              void loadNativeVideoStream(vid, "native-hls", true);
                            }
                          }}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="rounded-lg border border-white/25 px-3 py-1.5 hover:bg-white/10 active:opacity-75"
                        >
                          <Text class="text-[12px] font-medium text-white">尝试原生直连流</Text>
                        </View>
                        <View
                          onPress={() => {
                            const vid = det()?.episode.videoId;
                            openYouTubeLogin(() => {
                              embedError.set(null);
                              embedReady.set(false);
                              embedStarted = false;
                              embedFallbackAttempted = false;
                              if (vid) {
                                sessionPreferNative.add(vid);
                                void loadNativeVideoStream(vid, "native-hls", true);
                              }
                            });
                          }}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="rounded-lg border border-white/25 px-3 py-1.5 hover:bg-white/10 active:opacity-75"
                        >
                          <Text class="text-[12px] font-medium text-white">登录 YouTube</Text>
                        </View>
                        <View
                          onPress={() => {
                            const vid = det()?.episode.videoId;
                            if (!vid) return;
                            void openUrl(videoWatchUrl(vid, currentTime()));
                          }}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="rounded-lg border border-white/25 px-3 py-1.5 hover:bg-white/10 active:opacity-75"
                        >
                          <Text class="text-[12px] font-medium text-white">在浏览器打开</Text>
                        </View>
                      </View>
                    </View>
                  )}
                </If>
              </View>
            }
          >
            <If
              when={videoStreamUrl()}
              else={
                <View
                  testID="video-surface" onPress={e=>surface.press(e.clickCount)}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="w-full h-full items-center justify-center relative"
                >
                  <If when={Boolean(posterUrl())}>
                    <Image src={posterUrl()} class="w-full h-full object-cover" />
                  </If>
                  <If
                    when={nativeAuthRequired()}
                    else={
                      <View class="absolute inset-0 bg-black/38 items-center justify-center gap-2.5">
                        <View class="w-14 h-14 rounded-full bg-white/95 items-center justify-center">
                          <If
                            when={resolvingStream()}
                            else={<Ico icon={Play} size={22} class="text-[#14161A]" />}
                          >
                            <SipSpinner
                              size={24}
                              color="#181715"
                              trackColor="rgba(24,23,21,0.16)"
                              strokeWidth={2.5}
                            />
                          </If>
                        </View>
                        <Text class="text-[12px] font-medium text-white text-center px-6">
                          {resolvingStream()
                            ? "正在解析高清视频流…（再次点击可取消）"
                            : nativeVideoError()
                              ? nativeVideoError()
                              : "点击播放视频"}
                        </Text>
                        <If when={Boolean(nativeVideoError()) && !resolvingStream()}>
                          <View class="flex-row items-center gap-2 pt-1">
                            <View
                              onPress={() => {
                                nativeVideoError.set(null);
                                const vid = det()?.episode.videoId;
                                if (vid) void loadNativeVideoStream(vid, undefined, true);
                              }}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class="rounded-lg bg-white px-3 py-1 hover:opacity-90 active:opacity-75"
                            >
                              <Text class="text-[11.5px] font-medium text-[#14161A]">重试</Text>
                            </View>
                            <View
                              onPress={() => {
                                const vid = det()?.episode.videoId;
                                if (vid) void openUrl(videoWatchUrl(vid, currentTime()));
                              }}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class="rounded-lg border border-white/25 px-3 py-1 hover:bg-white/10 active:opacity-75"
                            >
                              <Text class="text-[11.5px] font-medium text-white">在浏览器打开</Text>
                            </View>
                          </View>
                        </If>
                      </View>
                    }
                  >
                    <View
                      class="absolute inset-0 items-center justify-center px-6 gap-3"
                      style={{ backgroundColor: "rgba(12, 11, 10, 0.88)", zIndex: 13 }}
                    >
                      <Text class="text-[13.5px] font-medium text-white text-center">
                        {isBiliVideoId(det()?.episode.videoId)
                          ? "B 站播放需要登录验证，登录后可继续播放"
                          : isTedVideoId(det()?.episode.videoId)
                            ? "TED 播放需要登录验证，登录后可继续播放"
                            : "当前代理节点触发 YouTube 机器人验证，登录后可继续播放"}
                      </Text>
                      <View class="flex-row flex-wrap items-center justify-center gap-2">
                        <View
                          onPress={() => {
                            const vid = det()?.episode.videoId;
                            if (isBiliVideoId(vid)) {
                              openBilibiliLogin(() => {
                                nativeAuthRequired.set(false);
                                if (vid) void loadNativeVideoStream(vid, "mp4", true);
                              });
                              return;
                            }
                            if (isTedVideoId(vid)) {
                              openTedLogin(() => {
                                nativeAuthRequired.set(false);
                                if (vid) void loadNativeVideoStream(vid, "native-hls", true);
                              });
                              return;
                            }
                            openYouTubeLogin(() => {
                              nativeAuthRequired.set(false);
                              if (vid) void loadNativeVideoStream(vid, "native-hls", true);
                            });
                          }}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="rounded-lg bg-white px-3.5 py-1.5 hover:opacity-90 active:opacity-75"
                        >
                          <Text class="text-[12px] font-medium text-[#14161A]">
                            {isBiliVideoId(det()?.episode.videoId)
                              ? "登录 B 站并重试"
                              : isTedVideoId(det()?.episode.videoId)
                                ? "登录 TED 并重试"
                                : "登录 YouTube 并重试"}
                          </Text>
                        </View>
                        <View
                          onPress={() => {
                            const vid = det()?.episode.videoId;
                            if (!vid) return;
                            void openUrl(videoWatchUrl(vid, currentTime()));
                          }}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="rounded-lg border border-white/25 px-3 py-1.5 hover:bg-white/10 active:opacity-75"
                        >
                          <Text class="text-[12px] font-medium text-white">在浏览器打开</Text>
                        </View>
                      </View>
                    </View>
                  </If>
                </View>
              }
            >
              {(stream) => (
                <View class="w-full h-full relative">
                  <Video
                    ref={(r: VideoRef) => {
                      videoRef = r;
                    }}
                    src={stream()}
                    poster={posterUrl() || undefined}
                    paused={paused()}
                    rate={rate()}
                    controls={false}
                    volume={level()}
                    onLoadStart={() => {
                      if (!paused()) videoBuffering.set(true);
                    }}
                    onLoad={(e) => {
                      clearNativeStallTimer();
                      nativeLoadedOnce = true;
                      if (e.duration > 0) duration.set(e.duration);
                      if(resumeVideo>0 && (!e.duration || resumeVideo<e.duration))videoRef?.seek(resumeVideo);
                      resumeVideo=0;
                      const vid = det()?.episode.videoId;
                      if (vid && videoMode() === "native") {
                        startNativeWatchdog(vid, playRequestId);
                      }
                    }}
                    onBuffer={(e) => {
                      if (!paused()) videoBuffering.set(e.isBuffering);
                    }}
                    onProgress={(e) => {
                      const prev = currentTime();
                      currentTime.set(e.currentTime);
                      listening.progress(e.currentTime,activeSegmentIndex());
                      persistPosition();
                      if (e.duration > 0) duration.set(e.duration);
                      if (
                        !paused() &&
                        (e.currentTime > prev + 0.01 ||
                          Math.abs(e.currentTime - playAnchorSec) >= 0.05)
                      ) {
                        clearNativeStallTimer();
                        nativeLoadedOnce = true;
                        nativeStuckAt = 0;
                        nativeNudged = false;
                        nativeWatchLastT = e.currentTime;
                        videoBuffering.set(false);
                      }
                    }}
                    onEnd={() => {
                      clearAllMediaTimers();
                      videoBuffering.set(false);
                      paused.set(true);
                      persistPosition(true, true);
                      listening.end();
                    }}
                    onError={() => {
                      clearNativeStallTimer();
                      clearNativeWatchTimer();
                      const vid = det()?.episode.videoId;
                      if (vid && videoMode() === "native") {
                        void recoverNativeVideo(vid);
                        return;
                      }
                      videoBuffering.set(false);
                      paused.set(true);
                      switchToEmbedMode("原生流播放受限，已自动切换为 YouTube 官方播放器");
                    }}
                    class="w-full h-full"
                  />
                  <View testID="video-surface" class="absolute inset-0 items-center justify-center" role="button"
                    accessibilityLabel="单击播放或暂停，双击全屏" onPress={e=>surface.press(e.clickCount)}
                    onContextMenu={(e) => {
                      const d = det();
                      if (!d) return;
                      showEpisodeMediaContextMenu(
                        {
                          episode: d.episode,
                          localMeta: d.localMeta,
                          currentTimeSec: currentTime(),
                          onRevealLocal: () => void revealLocalMediaById(d.episode.id),
                        },
                        e.pagePosition
                      );
                    }}
                  >
                    <If when={paused()}>
                      <View class="pointer-events-none w-14 h-14 rounded-full bg-black/50 items-center justify-center"><Ico icon={Play} size={23} class="text-white"/></View>
                    </If>
                  </View>
                  {/* Centered YouTube-style buffering indicator while video stream is loading/stalling */}
                  <If when={!paused() && videoBuffering()}>
                    <View
                      class="pointer-events-none absolute inset-0 items-center justify-center"
                      style={{ backgroundColor: "rgba(0, 0, 0, 0.22)", zIndex: 11 }}
                    >
                      <View
                        class="w-12 h-12 rounded-full items-center justify-center"
                        style={{ backgroundColor: "rgba(18, 17, 16, 0.72)" }}
                      >
                        <SipSpinner
                          size={22}
                          color="#FFFFFF"
                          trackColor="rgba(255,255,255,0.22)"
                          strokeWidth={2.4}
                        />
                      </View>
                    </View>
                  </If>
                </View>
              )}
            </If>
          </If>

          {/* In-Video Live Bilingual Subtitle Overlay */}
          <InVideoSubtitleOverlay />

          {/* Floating Fullscreen Top Exit Bar (only in Cinema Fullscreen) */}
          <If when={mediaFullscreen() && surface.visible()}>
            <View
              class="absolute top-4 left-5 right-5 flex-row items-center justify-between"
              style={{ zIndex: 14 }}
            >
              <View
                class="rounded-lg px-3 py-1.5 max-w-[70%]"
                style={{ backgroundColor: "rgba(12, 11, 10, 0.72)" }}
              >
                <Text class="line-clamp-1 text-[13px] font-medium text-white">
                  {episodeTitleZh() || det()!.episode.title}
                </Text>
              </View>
              <View
                onPress={() => setFullscreen(false)}
                role="button"
                class="flex-row items-center gap-1.5 rounded-lg px-3 py-1.5"
                style={{ backgroundColor: "rgba(12, 11, 10, 0.72)" }}
              >
                <Ico icon={Minimize2} size={13} class="text-white" />
                <Text class="text-[12px] text-white">退出全屏 (Esc)</Text>
              </View>
            </View>
          </If>

          {/* Cinema Fullscreen Bottom Controls */}
          <If when={mediaFullscreen() && surface.visible()}>
            <View class="absolute left-0 right-0 bottom-0" style={{ zIndex: 14 }}>
              <TransportBar cinema />
            </View>
          </If>
        </View>
      </If>
    );
  }

  return (
    <View
      testID="media-workspace"
      onLayout={(e) => {
        if (e.bounds.size.width > 0) workspaceWidth.set(e.bounds.size.width);
      }}
      class="flex-1 min-w-0 bg-background overflow-hidden relative"
      style={[motion.style, {
        flexDirection: reversed() ? "row-reverse" : "row",
        justifyContent: focused() ? "center" : "flex-start",
        paddingBottom: focused() ? 54 : 0,
      }]}
    >
      <If
        when={activeEpisodeDetail()}
        else={
          <View class="flex-1 min-w-0 flex-col bg-card">
            <If when={isFromWalk() && !mediaFullscreen()}>
              <View
                desktop={{ windowDrag: true }}
                class="flex-row items-center gap-2 pr-4 border-b border-[#E7E5DF]/70 dark:border-[#262420]"
                style={{
                  height: 44,
                  paddingLeft: !sidebarVisible() ? SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT : 16,
                }}
              >
                <View
                  onPress={() => sidebarVisible.update((v) => !v)}
                  role="button"
                  tooltip={<SipTooltip label={() => (sidebarVisible() ? "收起侧栏" : "展开侧栏")} />}
                  style={{ cursor: "pointer", flexShrink: 0 }}
                  class="p-1.5 rounded-md hover:bg-muted active:opacity-75"
                >
                  <Ico
                    icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
                    size={15}
                    class="text-muted-foreground"
                  />
                </View>
                <WalkReturn />
                <If when={readerReturnStack().length > 0}>
                  <ReaderReturnButton
                    title={() => {
                      const s = readerReturnStack();
                      return s.length > 0 ? s[s.length - 1].title : "";
                    }}
                    depth={() => readerReturnStack().length}
                    onPress={() => void returnToPreviousArticle()}
                  />
                </If>
              </View>
            </If>
            <View class="flex-1 w-full items-center justify-center">
              <SipEmptyState
                kind="listen"
                title={episodeLoading() ? "正在加载…" : "选一期开始精听"}
                hint={episodeLoading() ? undefined : "支持双语字幕、影院全屏与 AI 伴读"}
              />
            </View>
          </View>
        }
      >
        {(det) => (
          <>
            {/* 播放器始终挂载。专注时画面只占用正文右侧的留白。 */}
            <View
              testID="media-stage"
              class="min-w-0 flex-col overflow-hidden relative"
              style={focused() ? {
                position:"absolute", right:12, bottom:70, width:previewWidth(),
                height:previewWidth()*9/16, display:mediaFocus()==="video" ? "flex" : "none",
              } : {
                flex:1,
                minWidth:workspaceWidth() >= MIN_STAGE_WIDTH + MIN_PANEL_WIDTH + PLAYER_GUTTER ? MIN_STAGE_WIDTH : 280,
              }}
            >
              <If when={normalStage()}>
                <View
                  desktop={{ windowDrag: true }}
                  class="flex-row items-center justify-between gap-2 pr-4 border-b border-[#E7E5DF]/70 dark:border-[#262420]"
                  style={{
                    height: 44,
                    paddingLeft: isFromWalk() && !navigationVisible() && !reversed() ? SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT : 16,
                  }}
                >
                  <View class="flex-row items-center gap-2 flex-1 min-w-0 overflow-hidden">
                    <View
                      testID="media-navigation"
                      onPress={toggleNavigation}
                      role="button"
                      accessibilityLabel={navigationVisible() ? "收起侧栏" : "展开侧栏"}
                      tooltip={<SipTooltip label={() => (navigationVisible() ? "收起侧栏" : "展开侧栏")} /> }
                      style={{ cursor: "pointer", flexShrink: 0 }}
                      class="p-1.5 rounded-md hover:bg-muted active:opacity-75"
                    >
                      <Ico
                        icon={navigationVisible() ? PanelLeftClose : PanelLeftOpen}
                        size={15}
                        class="text-muted-foreground"
                      />
                    </View>
                    <If when={isFromWalk()}>
                      <WalkReturn />
                    </If>
                    <If when={readerReturnStack().length > 0}>
                      <ReaderReturnButton
                        title={() => {
                          const s = readerReturnStack();
                          return s.length > 0 ? s[s.length - 1].title : "";
                        }}
                        depth={() => readerReturnStack().length}
                        onPress={() => void returnToPreviousArticle()}
                      />
                    </If>
                    <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                      {[
                        det().show?.title || det().episode.showTitle || previewSession()?.title || "单集",
                        det().episode.published ? formatRelativeTime(det().episode.published) : "",
                        det().episode.duration ? formatDuration(det().episode.duration) : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                    <If when={previewSession()?.kind === "media"}>
                      <View
                        onPress={() => returnFromPreview()}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="ml-1 rounded-md border border-border bg-secondary px-2 py-0.5 hover:opacity-85 active:opacity-75"
                      >
                        <Text class="text-[11px] font-medium text-sip-accent">
                          {previewSession()?.returnLabel ? `← ${previewSession()!.returnLabel}` : "← 返回发现"}
                        </Text>
                      </View>
                    </If>
                  </View>

                  <View class="flex-row items-center gap-1" style={{ flexShrink: 0 }}>
                    <View
                      testID="media-favorite-btn"
                      onPress={() => void toggleEpisodeFavorite()}
                      role="button"
                      accessibilityLabel={t(det().isFavorite ? "media.unsaveEpisode" : "media.saveEpisode")}
                      accessibilityState={{ selected: det().isFavorite, disabled: favSaving() }}
                      tooltip={<SipTooltip label={() => t(det().isFavorite ? "media.unsaveEpisode" : "media.saveEpisode")} />}
                      activeStyle={sipIconPressStyle(favSaving())}
                      style={{ cursor: favSaving() ? "not-allowed" : "pointer", ...sipButtonTransition() }}
                      class={
                        favSaving()
                          ? "p-1.5 rounded-md opacity-55"
                          : det().isFavorite
                            ? "p-1.5 rounded-md bg-muted hover:bg-accent"
                            : "p-1.5 rounded-md hover:bg-accent"
                      }
                    >
                      <If
                        when={favSaving()}
                        else={
                          <Ico
                            icon={Bookmark}
                            size={15}
                            class={
                              det().isFavorite
                                ? SIP_ACCENT.text
                                : "text-muted-foreground"
                            }
                          />
                        }
                      >
                        <SipSpinner size={14} color={SIP_ACCENT.mark} trackColor="rgba(128,128,128,0.22)" />
                      </If>
                    </View>

                    <View ref={moreMenuOpenAnchor.ref}
                      onPress={() => moreMenuOpen.update((v) => !v)}
                      role="button"
                      tooltip={<SipTooltip label="单集更多操作" disabled={moreMenuOpen} />}
                      activeStyle={sipIconPressStyle(false)}
                      style={{ cursor: "pointer", ...sipButtonTransition() }}
                      class={
                        moreMenuOpen()
                          ? "p-1.5 rounded-md bg-muted"
                          : "p-1.5 rounded-md hover:bg-accent"
                      }
                    >
                      <Ico icon={Ellipsis} size={15} class="text-muted-foreground" />
                    </View>

                    <If when={!panelOpen()}>
                      <View
                        onPress={() => panelOpen.set(true)}
                        role="button"
                        activeStyle={sipPressStyle(false, 0.96)}
                        style={{ cursor: "pointer", ...sipButtonTransition() }}
                        class="flex-row items-center gap-1 rounded-md border border-border px-2 py-1 hover:bg-accent"
                      >
                        <Ico icon={left()?PanelLeftOpen:PanelRightOpen} size={13} class="text-muted-foreground" />
                        <Text class="text-[11px] text-muted-foreground">字幕栏</Text>
                      </View>
                    </If>
                  </View>
                </View>

                {/* Busy Status Banner */}
                <If when={mediaBusyLabel()}>
                  {(msg) => (
                    <View class="bg-muted border-b border-[#E7DFD2] dark:border-[#362C22] px-4 py-1.5 flex-row items-center gap-2">
                      <Ico icon={Cpu} size={13} class={SIP_ACCENT.icon} />
                      <Text class="text-[12px] text-[#7C2D12] dark:text-[#FCD34D]">{msg()}</Text>
                    </View>
                  )}
                </If>
              </If>

              <If when={pane()!==null}>
                <StudyDialog detail={det} index={activeSegmentIndex} jump={listening.jump} play={id=>void listening.play(id)}/>
              </If>
              <If when={styleMenuOpen()}>
                <Popup
                  anchor={styleMenuAnchor}
                  above
                  align="end"
                  close={() => {
                    styleMenuOpen.set(false);
                    surface.interacting.set(false);
                  }}
                >
                  <View
                    class="rounded-2xl border border-border bg-card p-3.5 shadow-xl"
                    style={{ width: 328 }}
                  >
                    <SubtitleStyleEditor compact />
                  </View>
                </Popup>
              </If>
              {/* Overflow Menu */}
              <If when={moreMenuOpen() && !mediaFullscreen()}>
                <Popup anchor={moreMenuOpenAnchor} close={()=>moreMenuOpen.set(false)}>
                  <SipPopoverCard
                    class="p-1.5 gap-0.5"
                    style={{ width: 232 }}
                  >
                    <Each of={["播放","章节","字幕","导出"] as const}>{name=>
                      <View role="button" style={{ cursor: "pointer" }} class="rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75" onPress={()=>{
                        moreMenuOpen.set(false);editLine.set(null);pane.set(name());
                      }}>
                        <Text class="text-[12px] text-foreground">{({"播放":"播放队列与定时停止","章节":"节目章节","字幕":"字幕来源与补译","导出":"导出字幕"})[name()]}</Text>
                      </View>}
                    </Each>
                    <If when={Boolean(det().episode.videoId)}>
                      <View
                        onPress={() => {
                          moreMenuOpen.set(false);
                          const vid = det().episode.videoId!;
                          if (videoMode() === "native") {
                            sessionPreferNative.delete(vid);
                            sessionEmbedBlocked.delete(vid);
                            embedFallbackAttempted = false;
                            switchToEmbedMode();
                          } else {
                            clearEmbedTimers();
                            sessionPreferNative.add(vid);
                            embedReady.set(false);
                            embedError.set(null);
                            videoMode.set("native");
                            void loadNativeVideoStream(vid, "native-hls", false);
                          }
                        }}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
                      >
                        <Ico icon={Tv} size={13} class="text-muted-foreground" />
                        <Text class="text-[12px] text-foreground">
                          {videoMode() === "native" ? "切换为 YouTube 官方播放器" : "使用内置原生播放器"}
                        </Text>
                      </View>
                    </If>
                    <If when={Boolean(det().transcript)}>
                      <View
                        onPress={() => {
                          moreMenuOpen.set(false);
                          void translateActiveEpisode(det().episode.id, "google", true);
                        }}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
                      >
                        <Ico icon={Languages} size={13} class="text-muted-foreground" />
                        <Text class="text-[12px] text-foreground">用免费翻译重译中文</Text>
                      </View>
                      <View
                        onPress={() => {
                          moreMenuOpen.set(false);
                          void translateActiveEpisode(det().episode.id, "llm", true);
                        }}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
                      >
                        <Ico icon={Feather} size={13} class={SIP_ACCENT.icon} />
                        <Text class="text-[12px] text-foreground">用 AI 模型精翻字幕</Text>
                      </View>
                      <View
                        onPress={() => {
                          moreMenuOpen.set(false);
                          copyFullTranscript();
                        }}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
                      >
                        <Ico icon={Copy} size={13} class="text-muted-foreground" />
                        <Text class="text-[12px] text-foreground">复制完整字幕文稿</Text>
                      </View>
                    </If>
                    <View
                      onPress={() => {
                        moreMenuOpen.set(false);
                        panelOpen.set(true);
                        activeTab.set("transcript");
                        enginePickerOpen.set(true);
                      }}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
                    >
                      <Ico icon={Cpu} size={13} class="text-muted-foreground" />
                      <Text class="text-[12px] text-foreground">重新转写 / 切换引擎</Text>
                    </View>
                    <If when={Boolean(det().episode.link || det().episode.videoId)}>
                      <View class="my-1 border-t border-border" />
                      <View
                        onPress={() => {
                          moreMenuOpen.set(false);
                          const ep = det().episode;
                          void openUrl(ep.link || (ep.videoId ? videoWatchUrl(ep.videoId) : ""));
                        }}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
                      >
                        <Ico icon={ExternalLink} size={13} class="text-muted-foreground" />
                        <Text class="text-[12px] text-foreground">在浏览器打开原页面</Text>
                      </View>
                    </If>
                  </SipPopoverCard>
                </Popup>
              </If>

              {/* Episode Title (only shown above Video; Audio card integrates its own clean title) */}
              <If when={normalStage() && Boolean(det().episode.videoId)}>
                <View class="px-5 pt-3.5 pb-1 gap-0.5">
                  <Text class="text-[18px] font-semibold text-foreground leading-snug">
                    {episodeTitleZh() || det().episode.title}
                  </Text>
                  <If when={Boolean(episodeTitleZh())}>
                    <Text class="text-[12.5px] text-muted-foreground leading-snug">
                      {det().episode.title}
                    </Text>
                  </If>
                </View>
              </If>

              {/* Single Mounted Video/Audio Stage — ZERO remount when toggling Fullscreen! */}
              <View class={normalStage() ? "px-5 pt-3" : "flex-1 flex-col"}>
                <MediaStageBox />
              </View>

              {/* Inline Transport Controls (only for Video; Audio embeds controls inside its card) + Scrollable Below-Player Content */}
              <If when={normalStage()}>
                <If when={Boolean(det().episode.videoId)}>
                  <View class="px-5 pt-3">
                    <TransportBar />
                  </View>
                </If>
                <View class="flex-1 px-5 py-2 gap-2 overflow-hidden"
                  onLayout={e => notesArea.set(Math.round(e.bounds.size.height))}>
                  <If when={hasAudioCaptions() && audioCaptionsOn()}>
                    <AudioSubtitles detail={det} lines={timed}
                      index={() => dragTime() === null ? activeSegmentIndex() : locateSubtitle()(dragTime()!)}
                      time={() => dragTime() ?? currentTime()} seek={listening.jump} />
                  </If>
                  {/* SubCast "below" mode: full synced transcript renders directly beneath the player */}
                  <If when={!isSideLayout()}>
                    <View class="flex-1 border-t border-border">
                      <MediaTranscriptBody
                        detail={det}
                        activeSegmentIndex={activeSegmentIndex}
                        autoFetchingSub={autoFetchingSub}
                        enginePickerOpen={enginePickerOpen}
                        setEnginePickerOpen={(v) => enginePickerOpen.set(v)}
                        onSeek={listening.jump}
                        embedded
                      />
                    </View>
                  </If>

                  {/* Collapsible Episode Notes */}
                  <If when={Boolean(det().episode.notes && det().episode.notes!.trim().length > 0)}>
                    <View class="rounded-xl border border-border bg-sidebar overflow-hidden">
                      <View
                        testID="media-episode-notes"
                        onPress={() => notesOpen.update((v) => !v)}
                        role="button"
                        activeStyle={sipPressStyle(false, 0.99)}
                        style={{ cursor: "pointer", ...sipColorTransition(120) }}
                        class="flex-row items-center justify-between px-3.5 py-2.5 hover:bg-accent"
                      >
                        <Text class="text-[12px] font-medium text-muted-foreground">
                          本集简介
                        </Text>
                        <Ico
                          icon={notesOpen() ? ChevronDown : ChevronRight}
                          size={13}
                          class="text-muted-foreground"
                        />
                      </View>
                      <If when={notesOpen()}>
                        <Scroll style={{maxHeight:hasAudioCaptions() && audioCaptionsOn()
                          ? Math.max(58, Math.min(240, notesArea() - 274)) : isSideLayout() ? 240 : 100}} contentClass="px-3.5 pb-3 pt-1">
                          <Text class="text-[12px] text-muted-foreground leading-relaxed">
                            {det().episode.notes!.replace(/<[^>]+>/g, " ").trim().slice(0, 1400)}
                          </Text>
                        </Scroll>
                      </If>
                    </View>
                  </If>
                </View>
              </If>
            </View>

            <If when={panelOpen() && normalStage()}>
              <Splitter
                testID="splitter-media"
                value={effectivePanelWidth}
                min={MIN_PANEL_WIDTH}
                max={maxPanelWidth}
                defaultValue={380}
                edge={left() ? "right" : "left"}
                onChange={(w) => mediaPanelWidth.set(Math.min(w, maxPanelWidth()))}
                onCommit={(w) =>
                  void updateSipTypography({ mediaPanelWidth: Math.min(w, maxPanelWidth()) })
                }
              />
            </If>
            <If when={panelOpen()}>
              <MediaCompanionPanel
                detail={det}
                width={panelWidth}
                focused={focused}
                transcriptTab={transcriptTab}
                reserveWindowButtons={() => reversed() && isFromWalk() && !navigationVisible()}
                onSwap={() => {
                  void updateCompanionPrefs({mediaPanelLeft:!left()});
                  transition();
                }}
                onFocus={toggleFocus}
                activeTab={shownTab}
                setActiveTab={(t) => activeTab.set(t)}
                activeSegmentIndex={activeSegmentIndex}
                autoFetchingSub={autoFetchingSub}
                enginePickerOpen={enginePickerOpen}
                setEnginePickerOpen={(v) => enginePickerOpen.set(v)}
                onSeek={listening.jump}
                stopReading={readingStop}
                beforeReading={()=>{listening.cancel();if(!paused()){if(videoMode()==="embed"){paused.set(true);videoBuffering.set(false);sendEmbedCmd({type:"pause"});}else togglePlay();}}}
                onCollapse={() => panelOpen.set(false)}
              />
            </If>
            <If when={focused()}>
              <MediaFocusBar width={readingWidth()} video={Boolean(det().episode.videoId)}
                paused={paused} loading={isPlaybackLoading} time={currentTime} duration={duration}
                rate={rate} toggle={togglePlay} seek={listening.jump} changeRate={changeSpeed}/>
            </If>
          </>
        )}
      </If>
    </View>
  );
}
