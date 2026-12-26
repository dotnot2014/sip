/**
 * [INPUT]: 活动、图表、灯箱和登录只在首次使用时挂载。sipEnterMotion 根据系统动效偏好显示剪贴板提示。appIcons 监听挑战回执。orderedDownloads 判断右下角占用。mediaReading 提供节目专注状态。 CLI 更新状态留在设置页。VideoDownloadDialog 统一视频下载确认。BookshelfView 注册书架查找和逐层退出。SubscriptionRemoveDialog 统一确认侧栏和发现页的退订。DiscoverHeader 和 SettingsView 注册当前查找框。navigation 提供栏目历史方向。workspaceLayout 分配窗口宽度。SipDialog 提供跨弹窗的反馈层。FontPicker 提供全局本机字体选择器。自定义选文工具时屏蔽页面快捷键。 study 区分字幕搜索和弹窗。playback 在节目页接收快捷键。MediaLightbox 提供全局全屏图片灯箱。depends on nsh primitives (keymap), appStore, useFolderScan, FeedGroupDialog, LocalFolderDialog, SelectionTools, WordCard, WalkView, walk, Sidebar, StreamList, ArticleReader, MediaWorkspace, DiscoverView, HighlightsView, VocabView, SettingsView, CommandModal, PosterModal, OnboardingOverlay
 * [OUTPUT]: 专注、弹窗和后台期间推迟图标奖励。灯箱按当前图片传入原帖地址。节目专注期间收起导航与列表。Esc 逐层关闭小画面和专注。 设置内 Mod+F 查找设置，Esc 先清空查询。侧栏和键盘共用后退与前进。优先返回关联文章、设置、预览和漫步。专注和全屏期间推迟更新建议。专注阅读保留当前文章和伴读状态。窄窗按需显示订阅侧栏。Esc 先关弹层，再收起侧栏或伴读栏。Mod+F 重新聚焦列表搜索。输入结束后可用 J/K 浏览结果，在播放页查找字幕。窗口前后台切换同步触发阅读心跳刷盘（`handleAppLifecycleChange`）。裸单键快捷键严格按活跃视图作用域隔离（文章阅读 / 音视频 / 电子书 / 漫步 / 灯箱 / 动态卡片），知识本（含生词拼写）、书架、发现与设置页不响应文章/媒体单字母快捷键。L 仅在媒体页快进，灯箱激活时 ←/→/H/L/Home/End 切图、=/−/0 缩放、O 打开原图、Esc 优先退出灯箱。Toast 用底色区分错误。T 键在阅读与动态页循环切换双语模式。漫步页支持 ←/→、J/K 与空格切换并受弹层守卫拦截。启动直接进入工作区。使用指南仅手动打开。exports SipShell borderless Readwise-style desktop workspace with scoped global keyboard shortcuts and zero redundant top TitleBar
 * [POS]: Top-level UI shell orchestrating full-height 3-pane layout, Knowledge Studio views, global keymap, and modals
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, cleanup, colorScheme, computed, effect, keymap, lifecycle, openUrl, signal, Text, View, windowSize } from "nsh";
import { sipEnterMotion } from "../utils/motion";
import { Window } from "nsh/desktop";
import { activeThemePalette, SIP_LAYOUT } from "../utils/tokens";
import { fitWorkspace } from "../utils/workspaceLayout";
import { mediaFocus, mediaFocused, exitMediaFocus } from "../store/mediaReading";
import { classifyClipboardUrl, type ClassifiedClipboardUrl } from "../utils/format";
import { configuringTools } from "../store/selection";
import { finding,pane } from "../store/study";
import { hasMediaPlayer, isMediaPlaying, playerAction, type PlayerAction } from "../store/playback";
import { showGlobalFeedback } from "../store/globalHud";
import type { BrowseDirection } from "../store/navigation";
import { openBookReader, openBookshelf, triggerBookReaderNav } from "../store/bookStore";
import {
  activeArticle,
  activeChannel,
  activeTasks,
  activeEpisodeDetail,
  aiArtifactModal,
  finishAndAdvance,
  articleReadAloudTick,
  articleVersion,
  bootstrapApp,
  cardDeckNavTick,
  clipArrival,
  closeAiArtifactModal,
  closeImageLightbox,
  closeStreamSearch,
  focusStreamSearch,
  commandOpen,
  dismissToast,
  escapeDismissTick,
  handleAppLifecycleChange,
  imageLightbox,
  inspectorTab,
  inspectorVisible,
  mediaPanelVisible,
  isEffectiveMediaView,
  lastClipsTab,
  linkPlatformFilter,
  initSavedAppearance,
  initSavedUiLanguage,
  lightboxActionTick,
  lightboxActive,
  lightboxNavTick,
  loadCurrentStream,
  mediaFullscreen,
  navigateStream,
  notify,
  obsidianSources,
  onboardingOpen,
  openArticle,
  openClipsHub,
  openEpisode,
  openHighlightFromCommand,
  openSettingsPage,
  openSingleUrlInReader,
  pauseToastTimer,
  pendingDiscoverPreview,
  dismissPostUpdateNotice,
  postUpdateNotice,
  posterDraft,
  readerReturnStack,
  registerDialogEpochReader,
  reloadFilteredStream,
  resumeToastTimer,
  previewSession,
  returnFromPreview,
  takeBrowseStep,
  returnFromSettings,
  returnToPreviousArticle,
  saveHighlight,
  searchOpen,
  selectChannel,
  setImageLightboxIndex,
  settingsOpen,
  settingsSection,
  enterSidebarEditMode,
  exitSidebarEditMode,
  sidebarEditMode,
  sidebarCollapsed,
  sidebarVisible,
  sidebarWidth,
  sipSettings,
  socialLoginPrompt,
  streamWidth,
  subscribeSmart,
  toastMessage,
  toggleArticleBookmark,
  toggleArticleRead,
  triggerClipArrival,
  updateSipTypography,
} from "../store/appStore";
import { bilingualToggleTick } from "../utils/bilingual";
import { showCiteStamps } from "../store/study";
import { walk } from "../store/walk";
import { isFromWalk, WalkView } from "./WalkView";
import { ArticleReader } from "./ArticleReader";
import { BookMetaScraperModal } from "./BookMetaScraperModal";
import { BookPluginManagerModal } from "./BookPluginManagerModal";
import { BookSourceManagerModal } from "./BookSourceManagerModal";
import { SystemFontModal } from "./FontPicker";
import { BookReaderWorkspace } from "./BookReaderWorkspace";
import type { ShelfFinder } from "./shelfSession";
import { BookshelfView } from "./BookshelfView";
import { CalibreImportModal, KindleSendModal } from "./CalibreKindleModals";
import { WeReadSendModal } from "./WeReadSendModal";
import { WebDavBrowserModal } from "./WebDavBrowserModal";
import { CommandModal, dismissCommandStep } from "./CommandModal";
import { closeTopPopup, openPopupCount } from "./Popup";
import { dismissTopSipDialog, openSipDialogCount, sipDialogEpoch, activeDialogToastSlot, SipToastLayer } from "./SipDialog";
import { SipTooltip, isMacPlatform } from "./SipTooltip";
import type { DiscoverFinder } from "./DiscoverHeader";
import { DiscoverView } from "./DiscoverView";
import { ForYouView } from "./ForYouView";
import { LearningAssistantView } from "./LearningAssistantView";
import { loadAssistantState, startAssistantHeartbeatLoop } from "../store/assistant";
import { KnowledgeHub } from "./KnowledgeHub";
import { MediaLightbox } from "./MediaLightbox";
import { MediaWorkspace } from "./MediaWorkspace";
import { OnboardingOverlay } from "./OnboardingOverlay";
import { SubscriptionRemoveDialog } from "./SubscriptionRemoveDialog";
import { ArticleDeleteDialog } from "./ArticleDeleteDialog";
import { GlobalShortcutHud } from "./GlobalShortcutHud";
import { XBookmarkDeleteDialog } from "./XBookmarkDeleteDialog";
import { useFolderScan } from "./WatchFolders";
import { useWebDavSync } from "./WebDavSettings";
import { PosterModal, type PosterOptions } from "./PosterModal";
import { ActivityCenterDialog } from "./ActivityCenterDialog";
import { AiMemoryDialog } from "./AiMemoryDialog";
import { AiArtifactModal } from "./AiArtifactModal";
import { GlobalMiniPlayer } from "./GlobalMiniPlayer";
import { ReadAloudMiniBar } from "./ReadAloudMiniBar";
import { BriefingPictorialDialog } from "./BriefingPictorialDialog";
import { activityCenterOpen, openActivityCenter } from "../store/activity";
import {
  initGlobalClipNotifications,
  triggerGlobalClipboardClip,
  triggerGlobalClipboardOpen,
} from "../utils/globalClipper";
import { isClipsHubChannel } from "../utils/clipsHub";
import {
  cancelActiveShortcutRecording,
  feedRecordedKeystroke,
  formatGlobalShortcutLabel,
  isRecordingShortcut,
  resolveReadingFocusShortcut,
  syncAllGlobalShortcuts,
  unregisterAllGlobalShortcuts,
} from "../utils/globalShortcuts";
import { useNativeAppMenu } from "../utils/appMenu";
import { sipApi } from "../api/client";
import type { SettingsFinder } from "./SettingsJump";
import { SettingsView } from "./SettingsView";
import { UpdateWhatsNewCard } from "./UpdateWhatsNewCard";
import { VideoDownloadDialog } from "./VideoDownloadDialog";
import { dismissVideoDownload, downloadRequest } from "../store/videoDownload";
import { MediaDownloadDock } from "./MediaDownloadDock";
import { AgentCliUpdateFailedDialog } from "./AgentCliUpdateFailedDialog";
import { SubscriptionActionDialog } from "./FeedGroups";
import { FeedGroupDialog } from "./SettingsFeedsPanel";
import { groupDialogOpen } from "./FeedGroups";
import { LocalFolderDialog } from "./SettingsObsidianPanel";
import { PlatformIcon } from "./PlatformIcon";
import { Ico, X } from "./Icons";
import { SelectionTranslation, closeTranslation, translatingSelection } from "./SelectionTools";
import { SentenceAnalysisDialog, closeSentenceAnalysis, sentenceAnalysisVisible } from "./SentenceAnalysisDialog";
import { WordCard, closeWordCard, wordCardVisible } from "./WordCard";
import { Sidebar } from "./Sidebar";
import { SocialLoginDialog } from "./SocialLoginDialog";
import { BilibiliLoginDialog } from "./BilibiliLoginDialog";
import { TedLoginDialog } from "./TedLoginDialog";
import { YouTubeLoginDialog } from "./YouTubeLoginDialog";
import { SocialStreamView } from "./SocialStreamView";
import { listenForIconRewards, scheduleIconCheck } from "../store/appIcons";
import { IconReward } from "./IconReward";
import { orderedDownloads } from "../utils/downloadProgress";
import { Splitter } from "./Splitter";
import { StreamList } from "./StreamList";

let booted = false;

// 首次使用后保留宿主，让关闭时的清理和后续异步回执继续按原顺序执行。
function afterFirstOpen(open: () => unknown) {
  let mounted = false;
  return computed(() => {
    if (!mounted && open()) mounted = true;
    return mounted;
  });
}

export function SipShell(props: PosterOptions = {}) {
  const showActivity = afterFirstOpen(activityCenterOpen);
  const showArtifact = afterFirstOpen(aiArtifactModal);
  const showGallery = afterFirstOpen(imageLightbox);
  const showSignIn = afterFirstOpen(socialLoginPrompt);
  cleanup(listenForIconRewards());
  useFolderScan();
  useWebDavSync();
  useNativeAppMenu();
  if (!booted) {
    booted = true;
    registerDialogEpochReader(() => sipDialogEpoch());
    activeDialogToastSlot.set(() => (
      <SipToastLayer
        testID="sip-toast-modal"
        toast={() => {
          const cur = toastMessage();
          return cur && cur.dialogEpoch >= sipDialogEpoch() ? cur : null;
        }}
        bottomOffset={20}
        onDismiss={dismissToast}
        onPause={pauseToastTimer}
        onResume={resumeToastTimer}
      />
    ));
    void initSavedAppearance();
    void initSavedUiLanguage();
    void bootstrapApp();
  }

  const magicClip = signal<ClassifiedClipboardUrl | null>(null);
  let lastMagicClipUrl = "";
  let magicClipTimer: ReturnType<typeof setTimeout> | null = null;
  let prevLifecycle = lifecycle();
  const stopClipNoticeListener = initGlobalClipNotifications();
  cleanup(() => {
    if (magicClipTimer) {
      clearTimeout(magicClipTimer);
      magicClipTimer = null;
    }
    stopClipNoticeListener();
    unregisterAllGlobalShortcuts();
  });

  function focusMainWindow() {
    try {
      Window.get("main")?.focus();
    } catch {
      // ignore in headless or unsupported environments
    }
  }

  function revealMainWindowForClip() {
    dismissToast();
    commandOpen.set(false);
    if (lightboxActive()) {
      closeImageLightbox();
    }
    focusMainWindow();
  }

  function toggleMainWindowVisibility() {
    try {
      const win = Window.get("main");
      if (!win) return;
      const st = win.state();
      if (st?.visible && st?.focused) {
        if (isMacPlatform()) {
          win.hide();
        } else {
          win.minimize();
        }
        return;
      }
      win.focus();
    } catch {
      // ignore in headless or unsupported environments
    }
  }

  effect(() => {
    const s = sipSettings();
    // Narrow reactive tracking so unrelated setting mutations don't churn OS hotkey sync
    const _sig = JSON.stringify({
      m: s.globalShortcutsEnabled,
      g: s.globalShortcuts,
      ce: s.globalClipEnabled,
      cs: s.globalClipShortcut,
    });
    void _sig;
    void syncAllGlobalShortcuts(s, {
      clipClipboard: () => {
        void triggerGlobalClipboardClip({
          notify,
          saveSnippet: async (text: string) => {
            const created = await saveHighlight(
              {
                sourceKind: "web_clip",
                sourceId: `clip-${Date.now()}`,
                sourceTitle: "随手闪念",
                sourceAuthor: "全局剪藏",
                sourceUrl: "",
                quoteOrig: text,
                quoteZh: "",
                note: "",
                color: "amber",
              },
              ""
            );
            if (!created) {
              throw new Error("保存闪念失败");
            }
            return { id: created.id, quoteOrig: created.quoteOrig };
          },
          subscribeMediaUrl: async (url: string) => {
            const res = await subscribeSmart(url, "media", undefined, false, true);
            const ch = activeChannel();
            if (ch.mode === "clips" || (ch.mode === "media" && (ch.collection === "imported" || ch.collection === "link"))) {
              void loadCurrentStream(false);
            } else if (!isClipsHubChannel(ch)) {
              lastClipsTab.set({ kind: "all" });
            }
            if (res?.kind === "media") {
              return { showId: res.showId, episodeId: res.episodeId, title: res.title };
            }
            return null;
          },
          onClippedResult: (res) => {
            if (res.sources) obsidianSources.set(res.sources);
            const ch = activeChannel();
            if (
              res.source &&
              (ch.mode === "clips" ||
                (ch.mode === "obsidian" && (!ch.sourceId || ch.sourceId === res.source.id)))
            ) {
              void loadCurrentStream(false);
            } else if (res.source && !isClipsHubChannel(ch)) {
              lastClipsTab.set({ kind: "all" });
            }
            if (res.source) {
              triggerClipArrival(
                res.source.id,
                res.source.name,
                res.title || res.url,
                res.article?.id ?? null
              );
            }
          },
          onClippedFolderReady: async () => {
            await sipApi.listObsidianSources().catch(() => {});
          },
          onOpenClippedArticle: async (res) => {
            revealMainWindowForClip();
            clipArrival.set(null);
            if (res.source?.id) {
              await selectChannel({
                mode: "obsidian",
                sourceId: res.source.id,
                label: res.source.name,
              });
            } else {
              await openClipsHub({ kind: "all" });
            }
            if (res.article?.id) {
              await openArticle(res.article.id);
            }
          },
          onOpenClippedMedia: async (res) => {
            revealMainWindowForClip();
            if (res?.episodeId) {
              if (activeChannel().mode === "clips") {
                await loadCurrentStream(false, res.episodeId);
              } else {
                await selectChannel({ mode: "media", collection: "imported", label: "音视频" });
                linkPlatformFilter.set("all");
                await reloadFilteredStream();
              }
              await openEpisode(res.episodeId);
              return;
            }
            if (res?.showId) {
              await selectChannel({
                mode: "media",
                showId: res.showId,
                label: res.title || "音视频",
              });
              return;
            }
            await selectChannel({ mode: "media", collection: "imported", label: "音视频" });
          },
          onOpenClippedSnippet: async (res) => {
            revealMainWindowForClip();
            if (res?.id) {
              await openHighlightFromCommand(res.id);
              return;
            }
            await selectChannel({ mode: "highlights", label: "金句与海报" });
          },
        });
      },
      openClipboard: () => {
        void triggerGlobalClipboardOpen({
          notify,
          focusWindow: focusMainWindow,
          routeClipboardHit: (hit) => routeClipboardHit(hit, false),
          openRawUrl: (url) => void openSingleUrlInReader(url),
        });
      },
      toggleWindow: () => {
        toggleMainWindowVisibility();
      },
      openCommand: () => {
        const win = (() => {
          try {
            return Window.get("main");
          } catch {
            return null;
          }
        })();
        if (win?.state()?.focused && commandOpen()) {
          commandOpen.set(false);
          return;
        }
        focusMainWindow();
        commandOpen.set(true);
      },
      togglePlayback: () => {
        if (hasMediaPlayer()) {
          const wasPlaying = isMediaPlaying();
          const epTitle = activeEpisodeDetail()?.episode.title;
          playerAction("toggle");
          showGlobalFeedback({
            tone: "info",
            title: wasPlaying ? "已暂停播放" : "继续播放",
            detail: epTitle || undefined,
          });
        } else {
          showGlobalFeedback({
            tone: "info",
            title: "当前没有可控制的音视频",
            detail: "先在 Sip 中打开任意播客或视频",
          });
        }
      },
    });
  });

  function showMagicClip(hit: ClassifiedClipboardUrl) {
    if (magicClipTimer) clearTimeout(magicClipTimer);
    magicClip.set(hit);
    magicClipTimer = setTimeout(() => {
      magicClip.set(null);
    }, 9000);
  }

  function routeClipboardHit(hit: ClassifiedClipboardUrl, subscribe = false) {
    magicClip.set(null);
    if (hit.kind === "single_post" || hit.kind === "article") {
      void openSingleUrlInReader(hit.url);
      return;
    }
    if (hit.kind === "media") {
      if (subscribe) {
        void subscribeSmart(hit.url, "media");
      } else {
        pendingDiscoverPreview.set({ kind: "media", input: hit.url, title: hit.url });
        void selectChannel({ mode: "discover", label: "探索发现" });
      }
      return;
    }
    if (subscribe) {
      void subscribeSmart(hit.url, "social");
    } else {
      pendingDiscoverPreview.set({ kind: "social", input: hit.url, title: hit.url });
      void selectChannel({ mode: "discover", tab: "social", label: "探索发现" });
    }
  }

  effect(() => {
    const state = lifecycle();
    handleAppLifecycleChange(state);
    const becameActive = state === "active" && prevLifecycle !== "active";
    prevLifecycle = state;
    if (!becameActive) return;
    scheduleIconCheck();
    void Clipboard.readText()
      .then((text) => {
        const clean = text.trim();
        if (!clean || clean === lastMagicClipUrl) return;
        const hit = classifyClipboardUrl(clean);
        if (!hit) return;
        lastMagicClipUrl = clean;
        showMagicClip(hit);
      })
      .catch(() => {});
  });

  let prevChannelMode = activeChannel().mode;
  let prevArticleId = activeArticle()?.id ?? null;
  void loadAssistantState();
  const stopAssistantHb = startAssistantHeartbeatLoop();
  cleanup(stopAssistantHb);
  effect(() => {
    const mode = activeChannel().mode;
    const artId = activeArticle()?.id ?? null;
    if ((mode !== prevChannelMode || artId !== prevArticleId) && imageLightbox()) {
      closeImageLightbox();
    }
    prevChannelMode = mode;
    prevArticleId = artId;
  });

  const fromWalk = isFromWalk;
  const walking = () => activeChannel().mode === "walk";
  const readingBook = () => activeChannel().mode === "book-reader";
  const isSocialCards = () =>
    activeChannel().mode === "social" && sipSettings().socialViewMode === "cards";
  const isKnowledgeOrUtilityMode = () => {
    const m = activeChannel().mode;
    return (
      m === "vocab" ||
      m === "highlights" ||
      m === "stats" ||
      m === "discover" ||
      m === "recommend" ||
      m === "assistant" ||
      m === "books" ||
      m === "settings"
    );
  };
  const isStudioMode = () =>
    isKnowledgeOrUtilityMode() || walking() || fromWalk() || readingBook() || isSocialCards();
  // True only when ArticleReader is mounted (standard article stream or single-article drill-down from Walk)
  const isArticleReadingView = () =>
    (!isStudioMode() && !isEffectiveMediaView()) ||
    (fromWalk() && activeChannel().mode !== "media");
  // 专注阅读仍可用 J/K 浏览同一列表。
  const isStreamNavigableView = () =>
    !isStudioMode() && (!isEffectiveMediaView() || activeChannel().mode === "clips");
  const focusChannel = signal<ReturnType<typeof activeChannel> | null>(null);
  let focusHidInspector = false;
  const readingFocus = computed(() => focusChannel() === activeChannel() && isStreamNavigableView());
  const hideColumns = () => readingFocus() || mediaFocused();
  const canFocus = () => isStreamNavigableView() && Boolean(activeArticle());
  const exitReadingFocus = () => {
    focusChannel.set(null);
    if (focusHidInspector) {
      focusHidInspector = false;
      inspectorVisible.set(true);
    }
  };
  const toggleFocus = () => {
    if (readingFocus()) {
      exitReadingFocus();
    } else if (canFocus()) {
      if (inspectorVisible()) {
        focusHidInspector = true;
        inspectorVisible.set(false);
      } else {
        focusHidInspector = false;
      }
      focusChannel.set(activeChannel());
    }
  };
  effect(() => {
    if (readingFocus() && inspectorVisible()) {
      focusHidInspector = false;
    }
  });
  const revealSearch = () => {
    exitReadingFocus();
    focusStreamSearch();
  };
  let settingsFinder: SettingsFinder | null = null;
  let shelfFinder: ShelfFinder | null = null;
  let discoverFinder: DiscoverFinder | null = null;
  const drawerOpen = signal(false);
  const columns = computed(() => fitWorkspace({
    width: windowSize().width || 1380,
    pane: activeChannel().mode === "settings" ? "settings" : isStudioMode() ? "studio"
      : isEffectiveMediaView() ? (mediaPanelVisible() && activeEpisodeDetail() ? "media" : "player")
      : inspectorVisible() && activeArticle() ? "notes" : "article",
    navigation: !sidebarVisible() ? "hidden" : sidebarCollapsed() ? "rail" : "full",
    railWidth: SIP_LAYOUT.COLLAPSED_RAIL_W,
    sidebar: sidebarWidth(),
    stream: streamWidth(),
  }));
  const closeDrawer = () => {
    if (sidebarEditMode()) exitSidebarEditMode();
    drawerOpen.set(false);
  };
  const editSidebar = () => {
    enterSidebarEditMode();
    if (columns().drawer) drawerOpen.set(true);
    else sidebarVisible.set(true);
  };
  const toggleNavigation = () => {
    if (mediaFocused()) { mediaFocus.set("off"); return; }
    if (readingFocus()) {
      exitReadingFocus();
      if (columns().drawer) drawerOpen.set(true);
      else {
        sidebarVisible.set(true);
        sidebarCollapsed.set(false);
      }
      return;
    }
    if (sidebarEditMode()) return closeDrawer();
    if (columns().drawer) drawerOpen.update(open => !open);
    else sidebarVisible.update(visible => !visible);
  };
  const toggleSidebarShortcut = () => {
    if (sidebarEditMode() || hideColumns() || columns().drawer) return toggleNavigation();
    if (!sidebarVisible()) {
      sidebarVisible.set(true);
      sidebarCollapsed.set(false);
    } else {
      sidebarCollapsed.update(v => !v);
    }
  };
  const canToggleCompanion = () => isEffectiveMediaView()
    ? !mediaFullscreen() && Boolean(activeEpisodeDetail())
    : isArticleReadingView() || readingBook();
  const toggleCompanion = () => {
    if (!canToggleCompanion()) return;
    if (mediaFocused()) { mediaFocus.set("off"); return; }
    if (isEffectiveMediaView()) mediaPanelVisible.update(v => !v);
    else inspectorVisible.update(v => !v);
  };
  let drawerChannel = activeChannel();
  effect(() => {
    const channel = activeChannel();
    if (focusChannel() && !readingFocus()) exitReadingFocus();
    if (drawerOpen() && !columns().drawer) drawerOpen.set(false);
    if (sidebarEditMode() && channel !== drawerChannel) exitSidebarEditMode();
    if (drawerOpen() && channel !== drawerChannel) closeDrawer();
    drawerChannel = channel;
  });
  const overlayBlocked = (allowSettings = false) =>
    Boolean(
      drawerOpen() ||
      isRecordingShortcut() ||
      lightboxActive() ||
      openPopupCount() > 0 ||
      openSipDialogCount() > 0 ||
      configuringTools() ||
      translatingSelection() ||
      sentenceAnalysisVisible() ||
      wordCardVisible() ||
      commandOpen() ||
      posterDraft() ||
      aiArtifactModal() ||
      (!allowSettings && settingsOpen()) ||
      groupDialogOpen() ||
      onboardingOpen() ||
      socialLoginPrompt()
    );
  function media(action:PlayerAction){
    if(!isEffectiveMediaView())return false;
    if(!overlayBlocked())playerAction(action);
    return true;
  }
  // Global Readwise-style keyboard shortcuts (safely ignored while editing inputs or recording shortcuts)
  effect(() => {
    const combo = resolveReadingFocusShortcut(sipSettings());
    if (!combo) return;
    try {
      const unbind = keymap.bind(
        combo,
        ({ keystroke }) => {
          if (isRecordingShortcut()) {
            feedRecordedKeystroke(keystroke);
            return;
          }
          if (!overlayBlocked() && !media("full")) toggleFocus();
        },
        { when: "notEditing", overFocused: "pointer" }
      );
      cleanup(() => unbind());
    } catch {
      // Ignore invalid or OS-reserved shortcut strings
    }
  });
  keymap.bind("mod+f", ({ keystroke }) => {
    if (isRecordingShortcut()) {
      feedRecordedKeystroke(keystroke);
      return;
    }
    if (overlayBlocked()) return;
    if (activeChannel().mode === "settings") settingsFinder?.focus();
    else if (activeChannel().mode === "discover") discoverFinder?.focus();
    else if (activeChannel().mode === "books") shelfFinder?.focus();
    else if (isStreamNavigableView() || searchOpen()) revealSearch();
    else if (!pane()) media("find");
  }, { when: "notEditing" });
  function navigate(direction: BrowseDirection) {
    if (mediaFullscreen()) return;
    closeDrawer();
    if (direction === "back") {
      if (activeChannel().mode === "settings") return void returnFromSettings();
      if (readerReturnStack().length) return void returnToPreviousArticle();
      if (previewSession()) return returnFromPreview();
      if (fromWalk()) return void selectChannel({ mode: "walk", label: "随机漫步" });
    }
    if (activeChannel().mode === "settings" || previewSession() || fromWalk()) return;
    const point = takeBrowseStep(direction);
    if (!point) return;
    const ch = point.channel;
    if (ch.mode === "book-reader") return void openBookReader(ch.bookId, { restore: point });
    if (ch.mode === "books") return openBookshelf(ch.filter, point);
    void selectChannel(ch, { restore: point });
  }
  for (const [key, direction] of [["mod+[", "back"], ["mod+]", "forward"]] as const) {
    keymap.bind(key, ({ keystroke }) => {
      if (isRecordingShortcut()) return void feedRecordedKeystroke(keystroke);
      if (!overlayBlocked()) navigate(direction);
    }, { when: "notEditing" });
  }
  keymap.bind(
    "mod+v",
    ({ keystroke }) => {
      if (isRecordingShortcut()) {
        feedRecordedKeystroke(keystroke);
        return;
      }
      if (lightboxActive() || commandOpen() || settingsOpen() || onboardingOpen()) return;
      void Clipboard.readText()
        .then((text) => {
          const hit = classifyClipboardUrl(text);
          if (hit) {
            lastMagicClipUrl = hit.url;
            routeClipboardHit(hit, false);
          }
        })
        .catch(() => {});
    },
    { when: "notEditing" }
  );
  keymap.bind("mod+k", ({ keystroke }) => {
    if (isRecordingShortcut()) {
      feedRecordedKeystroke(keystroke);
      return;
    }
    commandOpen.update((v) => !v);
  }, { when: "always" });
  keymap.bind("mod+shift+a", ({ keystroke }) => {
    if (isRecordingShortcut()) {
      feedRecordedKeystroke(keystroke);
      return;
    }
    openActivityCenter();
  }, { when: "always" });
  keymap.bind(
    "mod+,",
    ({ keystroke }) => {
      if (isRecordingShortcut()) {
        feedRecordedKeystroke(keystroke);
        return;
      }
      commandOpen.set(false);
      openSettingsPage(settingsSection());
    },
    { when: "always" }
  );
  keymap.bind(
    "escape",
    () => {
      if (cancelActiveShortcutRecording()) return;
      if (downloadRequest()) {
        dismissVideoDownload();
        return;
      }
      if (lightboxActive()) {
        if (imageLightbox()) {
          closeImageLightbox();
          return;
        }
        escapeDismissTick.update((n) => n + 1);
        return;
      }
      if (openPopupCount() > 0) {
        closeTopPopup();
        escapeDismissTick.update((n) => n + 1);
        return;
      }
      if (configuringTools()) { configuringTools.set(false); return; }
      if (magicClip()) { magicClip.set(null); return; }
      if (postUpdateNotice()) { dismissPostUpdateNotice(); return; }
      if (commandOpen()) {
        dismissCommandStep();
        return;
      }
      if (socialLoginPrompt()) { socialLoginPrompt.set(null); return; }
      if (closeTranslation() || closeSentenceAnalysis() || closeWordCard()) return;
      if (onboardingOpen()) {
        onboardingOpen.set(false);
        return;
      }
      if (posterDraft()) {
        posterDraft.set(null);
        return;
      }
      if (aiArtifactModal()) {
        closeAiArtifactModal();
        return;
      }
      if (openSipDialogCount() > 0) {
        dismissTopSipDialog();
        return;
      }
      if (settingsOpen()) {
        settingsOpen.set(false);
        return;
      }
      if (sidebarEditMode() || drawerOpen()) { closeDrawer(); return; }
      if (activeChannel().mode === "discover" && discoverFinder?.cancel()) return;
      if (activeChannel().mode === "books" && shelfFinder?.cancel()) return;
      if (readingFocus()) { toggleFocus(); return; }
      if (searchOpen()) {
        closeStreamSearch();
        return;
      }
      if (pane()) { pane.set(null); return; }
      if (finding()) { finding.set(false); return; }
      if (mediaFocused() && !mediaFullscreen()) { exitMediaFocus(); return; }
      if (activeChannel().mode === "settings") {
        if (settingsFinder?.cancel()) return;
        void returnFromSettings();
        return;
      }
      if (isArticleReadingView() && inspectorVisible() && activeArticle()) {
        inspectorVisible.set(false);
        return;
      }
      if (fromWalk() && !mediaFullscreen()) {
        void selectChannel({ mode: "walk", label: "随机漫步" });
        return;
      }
      escapeDismissTick.update((n) => n + 1);
      if (mediaFullscreen()) playerAction("exit");
    },
    { when: "always" }
  );
  keymap.bind(
    {
      j: () => {
        if (walking()) {
          if (!overlayBlocked()) void walk.next();
          return;
        }
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("next");
          return;
        }
        if (media("back")) return;
        if (isStreamNavigableView()) navigateStream(1);
      },
      down: () => {
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("next");
          return;
        }
        if (media("next")) return;
        if (isStreamNavigableView()) navigateStream(1);
      },
      up: () => {
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("prev");
          return;
        }
        if (media("previous")) return;
        if (isStreamNavigableView()) navigateStream(-1);
      },
      pagedown: () => {
        if (overlayBlocked()) return;
        if (readingBook()) triggerBookReaderNav("next");
      },
      pageup: () => {
        if (overlayBlocked()) return;
        if (readingBook()) triggerBookReaderNav("prev");
      },
      "shift+space": () => {
        if (overlayBlocked()) return;
        if (readingBook()) triggerBookReaderNav("prev");
      },
      "shift+left": () => {
        if (!overlayBlocked()) media("shortBack");
      },
      "shift+right": () => {
        if (!overlayBlocked()) media("shortForward");
      },
      "=": () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "zoomIn", n: s.n + 1 }));
          return;
        }
        if (!overlayBlocked()) media("louder");
      },
      "-": () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "zoomOut", n: s.n + 1 }));
          return;
        }
        if (!overlayBlocked()) media("quieter");
      },
      "mod+=": () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "zoomIn", n: s.n + 1 }));
          return;
        }
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("zoomIn");
          return;
        }
        media("larger");
      },
      "mod+-": () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "zoomOut", n: s.n + 1 }));
          return;
        }
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("zoomOut");
          return;
        }
        media("smaller");
      },
      "shift+.": () => {
        if (!overlayBlocked()) media("faster");
      },
      "shift+,": () => {
        if (!overlayBlocked()) media("slower");
      },
      n: () => {
        if (!overlayBlocked() && isStreamNavigableView()) navigateStream(1);
      },
      p: () => {
        if (!overlayBlocked() && isStreamNavigableView()) navigateStream(-1);
      },
      left: () => {
        if (lightboxActive()) {
          lightboxNavTick.update((s) => ({ dir: -1, n: s.n + 1 }));
          return;
        }
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("left");
          return;
        }
        if (walking()) {
          walk.previous();
          return;
        }
        if (media("back")) return;
        if (isSocialCards()) {
          cardDeckNavTick.update((s) => ({ dir: -1, n: s.n + 1 }));
        }
      },
      right: () => {
        if (lightboxActive()) {
          lightboxNavTick.update((s) => ({ dir: 1, n: s.n + 1 }));
          return;
        }
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("right");
          return;
        }
        if (walking()) {
          void walk.next();
          return;
        }
        if (media("forward")) return;
        if (isSocialCards()) {
          cardDeckNavTick.update((s) => ({ dir: 1, n: s.n + 1 }));
        }
      },
    },
    { when: "notEditing", repeat: true, overFocused: "pointer" }
  );
  keymap.bind(
    {
      "[": () => {
        if (drawerOpen() && !commandOpen()) { closeDrawer(); return; }
        if (overlayBlocked() || activeChannel().mode === "vocab") return;
        toggleSidebarShortcut();
      },
      "]": () => {
        if (overlayBlocked()) return;
        toggleCompanion();
      },
      "/": () => {
        if (overlayBlocked()) return;
        if (!isStudioMode()) revealSearch();
      },
      e: () => {
        if (!overlayBlocked() && isStreamNavigableView()) void finishAndAdvance();
      },
      s: () => {
        if (overlayBlocked() || !isArticleReadingView()) return;
        const art = activeArticle();
        if (art) void toggleArticleBookmark(art);
      },
      b: () => {
        if (overlayBlocked() || !isArticleReadingView()) return;
        const art = activeArticle();
        if (art) void toggleArticleBookmark(art);
      },
      f: () => {
        if (!overlayBlocked() && !media("full")) toggleFocus();
      },
      c: () => {
        if (!overlayBlocked()) media("captions");
      },
      l: () => {
        if (lightboxActive()) {
          lightboxNavTick.update((s) => ({ dir: 1, n: s.n + 1 }));
          return;
        }
        if (!overlayBlocked()) media("forward");
      },
      m: () => {
        if (overlayBlocked() || media("mute") || !isArticleReadingView()) return;
        const art = activeArticle();
        if (art) void toggleArticleRead(art);
      },
      o: () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "openExternal", n: s.n + 1 }));
          return;
        }
        if (overlayBlocked() || !isArticleReadingView()) return;
        const art = activeArticle();
        if (art?.link) void openUrl(art.link);
      },
      "0": () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "zoomReset", n: s.n + 1 }));
        }
      },
      "mod+0": () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "zoomReset", n: s.n + 1 }));
          return;
        }
        if (!overlayBlocked() && readingBook()) {
          triggerBookReaderNav("zoomReset");
        }
      },
      home: () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "first", n: s.n + 1 }));
        }
      },
      end: () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "last", n: s.n + 1 }));
        }
      },
      r: () => {
        if (overlayBlocked() || !isArticleReadingView()) return;
        if (activeArticle()) {
          articleReadAloudTick.update((n) => n + 1);
        }
      },
      t: () => {
        if (overlayBlocked() || walking()) return;
        if (isEffectiveMediaView()) {
          const next = !showCiteStamps();
          showCiteStamps.set(next);
          notify(next ? "已显示正文时间戳" : "已隐藏正文时间戳");
          return;
        }
        if (activeChannel().mode === "social" || (isArticleReadingView() && activeArticle())) {
          bilingualToggleTick.update((n) => n + 1);
        }
      },
      "1": () => {
        if (overlayBlocked() || !isArticleReadingView()) return;
        if (activeArticle()?.rewriteBody) articleVersion.set("rewrite");
      },
      "2": () => {
        if (overlayBlocked() || !isArticleReadingView()) return;
        if (activeArticle()?.translationMd) articleVersion.set("translation");
      },
      "3": () => {
        if (overlayBlocked() || !isArticleReadingView()) return;
        if (activeArticle()) articleVersion.set("original");
      },
      h: () => {
        if (lightboxActive()) {
          lightboxNavTick.update((s) => ({ dir: -1, n: s.n + 1 }));
          return;
        }
        if (overlayBlocked() || !isArticleReadingView()) return;
        inspectorTab.set("notes");
        inspectorVisible.set(true);
      },
      k: () => {
        if (walking()) {
          if (!overlayBlocked()) walk.previous();
          return;
        }
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("prev");
          return;
        }
        if (media("toggle")) return;
        if (isStreamNavigableView()) navigateStream(-1);
      },
      space: () => {
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("next");
          return;
        }
        if (walking()) {
          void walk.next();
          return;
        }
        if (isEffectiveMediaView()) {
          media("toggle");
        }
      },
    },
    { when: "notEditing", overFocused: "pointer" }
  );

  return (
    <View class="flex-1 bg-background text-foreground flex-row overflow-hidden">
      {/* Left Warm Editorial Navigation Rail + Draggable Splitter (hidden in Cinema Fullscreen) */}
      <If when={columns().inline && !mediaFullscreen()}>
        <View class="flex-row shrink-0" style={{ display: hideColumns() ? "none" : "flex" }}>
          <Sidebar width={columns().sidebar} navigate={navigate} />
          <If when={!sidebarCollapsed()}>
            <Splitter
              testID="splitter-sidebar"
              value={() => columns().sidebar}
              min={184}
              max={() => columns().maxSidebar}
              defaultValue={226}
              edge="right"
              onChange={(w) => sidebarWidth.set(w)}
              onCommit={(w) => void updateSipTypography({ sidebarWidth: w })}
            />
          </If>
        </View>
      </If>

      {/* Main Content Area: Either Full-Width Knowledge Studio OR StreamList + Draggable Splitter + Reader/Media */}
      <If
        when={isStudioMode()}
        else={
          <View class="flex-1 min-w-0 flex-row overflow-hidden">
            <If when={!mediaFullscreen()}>
              <StreamList width={columns().stream} sidebarInline={columns().inline} hidden={hideColumns()} />
              <If when={!hideColumns()}>
                <Splitter
                  testID="splitter-stream"
                  value={() => columns().stream}
                  min={250}
                  max={() => columns().maxStream}
                  defaultValue={320}
                  edge="right"
                  onChange={(w) => streamWidth.set(w)}
                  onCommit={(w) => void updateSipTypography({ streamWidth: w })}
                />
              </If>
            </If>
            <If
              when={isEffectiveMediaView()}
              else={<ArticleReader
                onToggleNavigation={toggleNavigation}
                sidebarInline={columns().inline && !readingFocus()}
                focused={readingFocus()}
                onToggleFocus={toggleFocus}
              />}
            >
              <MediaWorkspace onToggleNavigation={toggleNavigation} sidebarInline={columns().inline} />
            </If>
          </View>
        }
      >
        <If when={activeChannel().mode === "discover"}>
          <DiscoverView register={finder=>{ discoverFinder=finder; }} />
        </If>
        <If when={walking()}><WalkView /></If>
        <If when={fromWalk()}>
          <If when={activeChannel().mode === "media"} else={<ArticleReader />}>
            <MediaWorkspace />
          </If>
        </If>
        <If when={activeChannel().mode === "recommend"}>
          <ForYouView />
        </If>
        <If when={activeChannel().mode === "assistant"}>
          <LearningAssistantView />
        </If>
        <If when={activeChannel().mode === "social"}>
          <SocialStreamView />
        </If>
        <If when={activeChannel().mode === "settings"}>
          <SettingsView editSidebar={editSidebar} navigationVisible={columns().inline || drawerOpen()} toggleNavigation={toggleNavigation}
            register={finder => { settingsFinder = finder; }} />
        </If>
        <If when={activeChannel().mode === "highlights" || activeChannel().mode === "vocab" || activeChannel().mode === "stats"}>
          <KnowledgeHub />
        </If>
        <If when={activeChannel().mode === "books"}>
          <BookshelfView register={finder => { shelfFinder = finder; }} />
        </If>
        <If when={activeChannel().mode === "book-reader"}>
          <BookReaderWorkspace />
        </If>
      </If>

      <If when={columns().drawer && drawerOpen() && !mediaFullscreen()}>
        <View testID="navigation-drawer" class="absolute inset-0 flex-row">
          <View class="flex-row bg-sidebar border-r border-border">
            <Sidebar navigate={navigate} width={Math.max(226, Math.min(320, sidebarWidth()))} onDismiss={closeDrawer} />
          </View>
          <View
            testID="navigation-scrim"
            role="button"
            accessibilityLabel="收起侧栏"
            onPress={closeDrawer}
            class="flex-1 bg-black/20"
          />
        </View>
      </If>

      {/* Global Overlays & Modals */}
      <WordCard />
      <SelectionTranslation />
      <SentenceAnalysisDialog />
      <LocalFolderDialog />
      <FeedGroupDialog />
      <SubscriptionActionDialog />
      <CommandModal workspace={{
        toggleNavigation: toggleSidebarShortcut,
        toggleCompanion: canToggleCompanion() ? toggleCompanion : undefined,
        toggleFocus: canFocus() ? toggleFocus : undefined,
        focusShortcut: (() => {
          const combo = resolveReadingFocusShortcut(sipSettings());
          return combo ? formatGlobalShortcutLabel(combo) : "F";
        })(),
        focused: readingFocus(),
        media: isEffectiveMediaView(),
      }} />
      <If when={showActivity()}><ActivityCenterDialog /></If>
      <AiMemoryDialog />
      <PosterModal renderPoster={props.renderPoster} />
      <If when={showArtifact()}><AiArtifactModal /></If>
      <CalibreImportModal />
      <KindleSendModal />
      <WeReadSendModal />
      <BookPluginManagerModal />
      <WebDavBrowserModal />
      <BookSourceManagerModal />
      <BookMetaScraperModal />
      <SystemFontModal />
      <ArticleDeleteDialog />
      <SubscriptionRemoveDialog />
      <XBookmarkDeleteDialog />
      <GlobalShortcutHud />
      <OnboardingOverlay />
      <If when={showGallery()}>
        <MediaLightbox
          open={() => Boolean(imageLightbox())}
          images={() => imageLightbox()?.images ?? []}
          captions={() => imageLightbox()?.captions ?? []}
          index={() => imageLightbox()?.index ?? 0}
          originUrl={() => {
            const box = imageLightbox();
            return box?.originUrls?.[box.index] || box?.originUrl || null;
          }}
          preferOrigin={() => Boolean(imageLightbox()?.originUrls)}
          onIndexChange={(next) => setImageLightboxIndex(next)}
          onClose={() => closeImageLightbox()}
        />
      </If>
      <If when={showSignIn()}>
        <SocialLoginDialog
          platform={() => socialLoginPrompt()?.platform ?? null}
          reason={() => socialLoginPrompt()?.reason ?? null}
          onClose={() => socialLoginPrompt.set(null)}
          onSuccess={() => {
            const cb = socialLoginPrompt()?.onSuccess;
            socialLoginPrompt.set(null);
            if (cb) void cb();
          }}
        />
      </If>
      <YouTubeLoginDialog />
      <BilibiliLoginDialog />
      <TedLoginDialog />

      {/* Magic Clipboard Smart Floating Capsule (appears silently when returning to Sip with a supported URL) */}
      <If when={magicClip()}>
        {(clip) => {
          const motion = sipEnterMotion({ y: 5, scale: 1, duration: 160 });
          const isPost = () => clip()?.kind === "single_post" || clip()?.kind === "article";
          return (
            <View
              testID="clipboard-magic-capsule"
              style={[
                motion.style,
                {
                  position: "absolute",
                  bottom: toastMessage() ? 66 : walking() ? 98 : 20,
                  right: 20,
                  maxWidth: 440,
                },
              ]}
              class="rounded-xl border border-border bg-card px-3.5 py-2.5 flex-row items-center gap-2.5 shadow-xl"
            >
              <If when={Boolean(clip()?.platform)}>
                <PlatformIcon platform={clip()?.platform ?? "rss"} size={15} variant="badge" />
              </If>
              <View class="flex-1 min-w-0">
                <Text class="text-[12px] font-medium text-foreground line-clamp-1">
                  {`检测到${clip()?.label ?? ""}`}
                </Text>
                <Text class="text-[11px] text-muted-foreground line-clamp-1">
                  {(clip()?.url ?? "").replace(/^https?:\/\//, "")}
                </Text>
              </View>
              <If
                when={isPost()}
                else={
                  <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                    <View
                      onPress={() => clip() && routeClipboardHit(clip()!, false)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="rounded-lg border border-border bg-background hover:bg-accent px-2.5 py-1 active:opacity-75"
                    >
                      <Text class="text-[11.5px] font-medium text-foreground">预览</Text>
                    </View>
                    <View
                      onPress={() => clip() && routeClipboardHit(clip()!, true)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="rounded-lg bg-primary px-2.5 py-1 hover:opacity-90 active:opacity-75"
                    >
                      <Text class="text-[11.5px] font-medium text-primary-foreground">+ 订阅</Text>
                    </View>
                  </View>
                }
              >
                <View
                  onPress={() => routeClipboardHit(clip(), false)}
                  role="button"
                  style={{ cursor: "pointer", flexShrink: 0 }}
                  class="rounded-lg bg-primary px-2.5 py-1 hover:opacity-90 active:opacity-75"
                >
                  <Text class="text-[11.5px] font-medium text-primary-foreground">立即精读</Text>
                </View>
              </If>
              <View
                onPress={() => magicClip.set(null)}
                role="button"
                accessibilityLabel="关闭剪贴板提示"
                tooltip={<SipTooltip label="忽略" placement="top" />}
                style={{ width: 24, height: 24, cursor: "pointer", flexShrink: 0 }}
                class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
              >
                <Ico icon={X} size={13} class="text-muted-foreground" />
              </View>
            </View>
          );
        }}
      </If>

      {/* Persistent Daily Briefing Mini Player (continues playing across views) */}
      <GlobalMiniPlayer walking={walking} />
      {/* Article / AI answer read-aloud keeps playing in the background across views */}
      <ReadAloudMiniBar />
      <BriefingPictorialDialog />

      <AgentCliUpdateFailedDialog />

      {/* Bottom-right floating media download progress dock (only mounted during active downloads) */}
      <VideoDownloadDialog />
      <MediaDownloadDock walking={walking} magicClipVisible={() => Boolean(magicClip())} />

      <IconReward
        blocked={() => lifecycle() !== "active" || overlayBlocked(true) ||
          mediaFullscreen() || hideColumns() || !!postUpdateNotice() || !!magicClip()}
        bottom={() => orderedDownloads(activeTasks()).length ? null : walking() ? 162 : 84}
      />

      {/* Theme-Adaptive Floating Toast with Smooth Spring Entrance & Accessible Dark-Mode Contrast */}
      <SipToastLayer
        toast={() => {
          const cur = toastMessage();
          if (!cur) return null;
          if (openSipDialogCount() > 0 && cur.dialogEpoch >= sipDialogEpoch()) {
            return null;
          }
          return cur;
        }}
        bottomOffset={walking() ? 98 : 20}
        dimmed={() => {
          const cur = toastMessage();
          return Boolean(cur && openSipDialogCount() > 0 && cur.dialogEpoch < sipDialogEpoch());
        }}
        onDismiss={dismissToast}
        onPause={pauseToastTimer}
        onResume={resumeToastTimer}
      />
    </View>
  );
}
