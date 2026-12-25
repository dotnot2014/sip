/**
 * [INPUT]: globalShortcuts 显示本机组合键。i18n 提供命令和分组名称。SipShell 提供当前可用的分栏操作。depends on Clipboard from "nsh", sipApi, appStore, bookStore, openSubscriptionManager from FeedGroups, Icons, PLATFORM_ORDER/platformBadgeMeta from socialMeta, SIP_THEMES from tokens
 * [OUTPUT]: 收藏命令复用侧栏入口。buildCommandCatalog 只构造固定操作。buildLibraryCommands 延迟构造订阅和书籍命令。复制命令读取剪贴板结果后提示。WorkspaceCommands 区分文章和播放器。exports CommandAction interface (含精简展示标签与隐藏 keywords 检索词) and buildCommandCatalog() reactive command list builder (含订阅整理台快捷指令) for Spotlight Cmd+K
 * [POS]: Static + subscribed-channel command registry extracted from CommandModal to keep modal UI concise and modular
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { formatGlobalShortcutLabel } from "../utils/globalShortcuts";
import { isNetBookSourcesEnabled, isQiaomuEbookEnabled } from "../utils/labs";
import { Clipboard } from "nsh";
import { sipApi } from "../api/client";
import {
  enterSidebarEditMode,
  loadCurrentStream,
  markCurrentAllRead,
  subscribedShows,
  notify,
  openDiscoverPage,
  openSettingsPage,
  openSavedHub,
  rssPersonalFeeds,
  selectChannel,
  setAppColorMode,
  setAppTheme,
  setAppUiLanguage,
  sipSettings,
  socialFeeds,
  subscribedQiaomuSources,
  toggleAppColorMode,
} from "../store/appStore";
import {
  books,
  calibreModalOpen,
  importBooksViaPicker,
  kindleModalBookId,
  openBookReader,
  openBookshelf,
  reloadBooks,
  syncWebDavNow,
  webDavBrowserOpen,
  webDavModalOpen,
  webDavStatus,
} from "../store/bookStore";
import { PLATFORM_ORDER, platformBadgeMeta } from "../utils/socialMeta";
import {
  getUiLanguageAutonym,
  resolvedUiLocale,
  SIP_UI_LANGUAGE_OPTIONS,
  t,
} from "../utils/i18n";
import { SIP_THEMES } from "../utils/tokens";
import { openSubscriptionManager } from "./FeedGroups";
import { openActivityCenter } from "../store/activity";
import { openAiMemoryModal } from "../store/aiMemory";
import { checkForUpdatesNow, restartToApplyUpdate, updaterState } from "../store/updater";
import {
  ArrowLeftRight,
  BarChart3,
  BookMarked,
  BookOpen,
  Bookmark,
  Cloud,
  Compass,
  Copy,
  FolderSync,
  Globe,
  GraduationCap,
  Headphones,
  Highlighter,
  Activity,
  Inbox,
  Maximize2,
  MessageCircle,
  Minimize2,
  Monitor,
  Palette,
  PanelLeftClose,
  PanelRightOpen,
  RefreshCw,
  Rss,
  Settings,
  Shuffle,
  SlidersHorizontal,
  Sun,
  Tv,
} from "./Icons";

export interface CommandAction {
  id: string;
  label: string;
  group: string;
  keywords?: string;
  shortcut?: string;
  icon: string;
  run: () => void;
}

export interface WorkspaceCommands {
  toggleNavigation: () => void;
  toggleCompanion?: () => void;
  toggleFocus?: () => void;
  focusShortcut?: string;
  focused: boolean;
  media: boolean;
}

export function buildCommandCatalog(workspace: WorkspaceCommands): CommandAction[] {
  const base: CommandAction[] = [
    {
      id: "nav-inbox",
      label: t("command.navInbox"),
      group: t("command.groupNav"),
      keywords: "inbox 收件箱 乔木精选",
      icon: Inbox,
      run: () => void selectChannel({ mode: "qiaomu", label: t("nav.featured") }),
    },
    {
      id: "nav-recommend",
      label: t("command.navForYou"),
      group: t("command.groupNav"),
      keywords: "briefing 每日简报 3+10 推荐",
      icon: Sun,
      run: () => void selectChannel({ mode: "recommend", label: t("nav.forYou") }),
    },
    {
      id: "nav-walk",
      label: t("command.navWalk"),
      group: t("command.groupNav"),
      keywords: "walk 漫步 书摘",
      icon: Shuffle,
      run: () => void selectChannel({ mode: "walk", label: t("nav.walk") }),
    },
    {
      id: "edit-sidebar",
      label: t("command.sidebarItems"),
      group: t("command.groupNav"),
      keywords: "sidebar customize hide edit 侧栏 隐藏 自定义 编辑",
      icon: Settings,
      run: () => enterSidebarEditMode(),
    },
    {
      id: "nav-media",
      label: t("command.navMedia"),
      group: t("command.groupNav"),
      keywords: "media podcast video 播客 视频",
      icon: Tv,
      run: () => void selectChannel({ mode: "media", label: t("nav.allMedia") }),
    },
    ...(sipSettings().showStats !== false
      ? [
          {
            id: "nav-stats",
            label: t("command.navStats"),
            group: t("command.groupNav"),
            keywords: "stats analytics 学习分析 画像",
            icon: BarChart3,
            run: () => void selectChannel({ mode: "stats", label: t("nav.stats") }),
          },
        ]
      : []),
    {
      id: "lang-system",
      label: t("command.switchLanguageTo", { label: t("appearance.languageFollowSystem") }),
      group: t("command.groupLanguage"),
      icon: Monitor,
      run: () => {
        void setAppUiLanguage("system").then(() => {
          notify(
            t("appearance.languageSwitched", {
              label: `${t("appearance.languageFollowSystem")} (${getUiLanguageAutonym(resolvedUiLocale())})`,
            })
          );
        });
      },
    },
    ...SIP_UI_LANGUAGE_OPTIONS.map((opt) => ({
      id: `lang-${opt.id}`,
      label: t("command.switchLanguageTo", { label: opt.autonym }),
      group: t("command.groupLanguage"),
      icon: Globe,
      run: () => {
        void setAppUiLanguage(opt.id).then(() => {
          notify(t("appearance.languageSwitched", { label: opt.autonym }));
        });
      },
    })),
    ...(sipSettings().showSocial !== false
      ? [
          {
            id: "nav-social",
            label: t("nav.allSocial"),
            group: t("command.groupNav"),
            keywords: "social x twitter 微博 即刻 知乎",
            icon: MessageCircle,
            run: () => void selectChannel({ mode: "social", label: t("nav.allSocial") }),
          },
          {
            id: "nav-hn",
            label: "Hacker News",
            group: t("command.groupNav"),
            keywords: "hn hacker news 速读",
            icon: Compass,
            run: () =>
              void selectChannel({
                mode: "social",
                platform: "hn",
                label: "Hacker News",
              }),
          },
          {
            id: "nav-social-discover",
            label: t("command.discoverPeople"),
            group: t("command.groupActions"),
            keywords: "social x 微博 博主 订阅",
            icon: MessageCircle,
            run: () => openDiscoverPage("social"),
          },
        ]
      : []),
    {
      id: "nav-bookshelf",
      label: t("nav.bookshelf"),
      group: t("command.groupNav"),
      keywords: "bookshelf epub pdf mobi azw3 文本 电子书",
      icon: BookOpen,
      run: () => openBookshelf("all"),
    },
    {
      id: "act-activity-center",
      label: t("nav.activity"),
      group: t("command.groupActions"),
      keywords: "activity 后台任务中心 待处理 转写 翻译 同步 产出",
      shortcut: formatGlobalShortcutLabel("mod+shift+a"),
      icon: Activity,
      run: () => openActivityCenter(),
    },
    {
      id: "act-ai-memory",
      label: t("command.aiMemory"),
      group: t("command.groupActions"),
      keywords: "memory.md 记忆 关注领域 伴读风格",
      icon: Highlighter,
      run: () => openAiMemoryModal(),
    },
    {
      id: "act-manage-subscriptions",
      label: t("command.organize"),
      group: t("command.groupActions"),
      keywords: "subscriptions 批量 筛选 静默 移组 退订",
      icon: SlidersHorizontal,
      run: () => openSubscriptionManager({ tab: "subscriptions", kind: "all" }),
    },
    {
      id: "act-webdav-sync",
      label: t("command.syncBooks"),
      group: t("command.groupActions"),
      keywords: "webdav icloud 坚果云 alist 云同步",
      icon: Cloud,
      run: () => {
        if (webDavStatus()?.configured) void syncWebDavNow(true);
        else openSettingsPage("books");
      },
    },
    {
      id: "act-webdav-browse",
      label: t("command.browseCloud"),
      group: t("command.groupActions"),
      keywords: "webdav icloud alist 云端目录 挑书",
      icon: Cloud,
      run: () => {
        if (webDavStatus()?.configured) webDavBrowserOpen.set(true);
        else openSettingsPage("books");
      },
    },
    {
      id: "act-webdav-config",
      label: t("command.cloudSetup"),
      group: t("command.groupActions"),
      keywords: "webdav icloud 坚果云 设置 云同步",
      icon: Cloud,
      run: () => {
        openBookshelf("all");
        webDavModalOpen.set(true);
      },
    },
    {
      id: "act-kindle-sync",
      label: t("command.kindleSync"),
      group: t("command.groupActions"),
      keywords: "kindle koreader 传书 进度 批注",
      icon: ArrowLeftRight,
      run: () => kindleModalBookId.set(books()[0]?.id ?? "__sync__"),
    },
    {
      id: "act-watch-scan",
      label: t("command.scanBooks"),
      group: t("command.groupActions"),
      icon: FolderSync,
      run: () => {
        void sipApi
          .scanWatchFolder()
          .then(async (res) => {
            if (!res.configured) notify(t("command.folderRequired"));
            else {
              await reloadBooks();
              notify(t("command.importCount", { n: res.imported, m: res.scraped }));
            }
          })
          .catch((e) => notify(String(e), "error"));
      },
    },
    {
      id: "act-import-books",
      label: t("nav.importLocalBooks"),
      group: t("command.groupActions"),
      icon: BookOpen,
      run: () => void importBooksViaPicker(),
    },
    {
      id: "act-calibre",
      label: t("nav.addFromCalibre"),
      group: t("command.groupActions"),
      keywords: "calibre 书库 导入",
      icon: BookMarked,
      run: () => calibreModalOpen.set(true),
    },
    ...((updaterState().phase === "ready" || updaterState().phase === "scheduled") &&
    updaterState().update
      ? [
          {
            id: "act-restart-update",
            label: t("command.restartUpdate", { version: updaterState().update!.version }),
            group: t("command.groupActions"),
            icon: RefreshCw,
            run: () => void restartToApplyUpdate(),
          },
        ]
      : []),
    {
      id: "act-check-updates",
      label: t("command.checkUpdates"),
      group: t("command.groupActions"),
      icon: RefreshCw,
      run: () => {
        openSettingsPage("about");
        void checkForUpdatesNow({ quiet: false });
      },
    },
    {
      id: "act-discover-books",
      label: t("bookshelf.discoverBooks"),
      group: t("command.groupActions"),
      keywords: [
        "books hacker books gutenberg 公版书",
        isNetBookSourcesEnabled() ? "网络书源" : "",
        isQiaomuEbookEnabled() ? "乔木书库" : "",
      ]
        .filter(Boolean)
        .join(" "),
      icon: Compass,
      run: () => openDiscoverPage("books"),
    },
    ...(sipSettings().showHighlights
      ? [
          {
            id: "nav-highlights",
            label: t("command.notePosters"),
            group: t("command.groupNotebook"),
            keywords: "highlights 金句 划线 笔记 海报工坊",
            icon: Highlighter,
            run: () => void selectChannel({ mode: "highlights", label: t("command.notePosters") }),
          },
        ]
      : []),
    ...(sipSettings().showVocab
      ? [
          {
            id: "nav-vocab",
            label: t("nav.vocabFull"),
            group: t("command.groupNotebook"),
            keywords: "vocab 生词本 间隔复习 闪卡",
            icon: GraduationCap,
            run: () => void selectChannel({ mode: "vocab", label: t("nav.vocabFull") }),
          },
        ]
      : []),
    ...(sipSettings().showXBookmarks !== false
      ? [
          {
            id: "nav-x-bookmarks",
            label: t("nav.xBookmarks"),
            group: t("command.groupNotebook"),
            keywords: "x twitter bookmarks 书签",
            icon: MessageCircle,
            run: () => void selectChannel({ mode: "x_bookmarks", label: t("nav.xBookmarks") }),
          },
        ]
      : []),
    {
      id: "nav-bookmarks",
      label: t("command.savedItems"),
      group: t("command.groupNav"),
      keywords: "bookmarks saved 收藏",
      shortcut: "S",
      icon: Bookmark,
      run: () => void openSavedHub(),
    },
    {
      id: "act-discover",
      label: t("nav.discover"),
      group: t("command.groupActions"),
      keywords: "discover youtube 播客 乔木精选 rss 搜索",
      icon: Compass,
      run: () => openDiscoverPage(),
    },
    {
      id: "act-focus",
      label: t("command.toggleSidebar"),
      group: t("command.groupView"),
      keywords: "sidebar navigation 导航",
      shortcut: "[",
      icon: PanelLeftClose,
      run: workspace.toggleNavigation,
    },
    ...(workspace.toggleFocus ? [{
      id: "act-reading-focus",
      label: workspace.focused ? t("command.leaveFocus") : t("command.focusReading"),
      group: t("command.groupView"),
      keywords: "reading focus 专注阅读",
      shortcut: workspace.focusShortcut || "F",
      icon: workspace.focused ? Minimize2 : Maximize2,
      run: workspace.toggleFocus,
    }] : []),
    ...(workspace.toggleCompanion ? [{
      id: "act-inspector",
      label: workspace.media ? t("command.toggleCaptions") : t("command.toggleInspector"),
      group: t("command.groupView"),
      keywords: workspace.media ? "transcript 字幕" : "inspector ai 助手 笔记栏",
      shortcut: "]",
      icon: PanelRightOpen,
      run: workspace.toggleCompanion,
    }] : []),
    {
      id: "act-toggle-color-mode",
      label: t("nav.toggleColorMode"),
      group: t("command.groupAppearance"),
      icon: Sun,
      run: () => void toggleAppColorMode(),
    },
    {
      id: "act-follow-system-mode",
      label: t("command.systemAppearance"),
      group: t("command.groupAppearance"),
      keywords: "system theme 自动 浅色 深色",
      icon: Monitor,
      run: () => void setAppColorMode("system"),
    },
    ...SIP_THEMES.map((theme) => ({
      id: `act-theme-${theme.id}`,
      label: t("command.themeName", { name: theme.name }) + (theme.isDefault ? t("common.defaultParen") : ""),
      group: t("command.groupAppearance"),
      keywords: `theme 切换主题 ${theme.name} ${theme.description}`,
      icon: Palette,
      run: () => void setAppTheme(theme.id),
    })),
    {
      id: "act-refresh",
      label: t("command.refreshChannel"),
      group: t("command.groupActions"),
      icon: RefreshCw,
      run: () => void loadCurrentStream(true),
    },
    {
      id: "act-readall",
      label: t("command.readAll"),
      group: t("command.groupActions"),
      icon: Inbox,
      run: () => void markCurrentAllRead(),
    },
    {
      id: "act-export-hl",
      label: t("command.copyNotes"),
      group: t("command.groupNotebook"),
      keywords: "export markdown 金句 导出",
      icon: Copy,
      run: () => {
        void sipApi.exportHighlightsMarkdown()
          .then(({ markdown }) => Clipboard.write({ text: markdown }))
          .then(status => {
            if (status === "failed") notify(t("common.copyFailed"), "error");
            else notify(t(status === "written" ? "command.copiedNotes" : "command.requestedCopy"));
          })
          .catch(() => notify(t("common.copyFailed"), "error"));
      },
    },
    {
      id: "act-settings",
      label: t("command.openSettings"),
      group: t("command.groupSystem"),
      shortcut: formatGlobalShortcutLabel("mod+,"),
      icon: Settings,
      run: () => openSettingsPage("ai"),
    },
  ];

  return base;
}

export function buildLibraryCommands(): CommandAction[] {
  const showCmds: CommandAction[] = subscribedShows()
    .map((s) => ({
      id: `show-${s.id}`,
      label: s.title,
      group: t("command.sectionMedia"),
      icon: s.kind === "youtube" ? Tv : Headphones,
      run: () => void selectChannel({ mode: "media", showId: s.id, label: s.title }),
    }));

  const feedCmds: CommandAction[] = rssPersonalFeeds()
    .map((f) => ({
      id: `feed-${f.id}`,
      label: f.title,
      group: t("command.groupRss"),
      icon: Rss,
      run: () => void selectChannel({ mode: "personal", feedId: f.id, label: f.title }),
    }));

  const socialPlatSet = new Set(socialFeeds().map((f) => (f.platform || "web").toLowerCase()));
  const socialPlatCmds: CommandAction[] = PLATFORM_ORDER.filter((pid) =>
    socialPlatSet.has(pid)
  ).map((pid) => {
    const meta = platformBadgeMeta(pid);
    return {
      id: `social-plat-${pid}`,
      label: t("command.platformOnly", { name: meta.label }),
      group: t("command.groupPlatform"),
      icon: MessageCircle,
      run: () => void selectChannel({ mode: "social", platform: pid, label: meta.label }),
    };
  });

  const socialFeedCmds: CommandAction[] = socialFeeds().map((f) => {
    const meta = platformBadgeMeta(f.platform);
    return {
      id: `social-feed-${f.id}`,
      label: `${f.title}${f.handle ? ` (${f.handle})` : ""}`,
      group: t("command.socialGroup", { name: meta.label }),
      icon: MessageCircle,
      run: () => void selectChannel({ mode: "social", feedId: f.id, label: f.title }),
    };
  });

  const qiaomuCmds: CommandAction[] = subscribedQiaomuSources()
    .map((s) => ({
      id: `qm-${s.id}`,
      label: s.name,
      group: t("command.featuredGroup", { name: s.divider }),
      icon: Rss,
      run: () => void selectChannel({ mode: "qiaomu", sourceId: s.id, label: s.name }),
    }));

  const bookCmds: CommandAction[] = books().map((b) => ({
    id: `book-${b.id}`,
    label: `《${b.title}》${b.author ? ` · ${b.author}` : ""}`,
    group: `${t("nav.bookshelf")} · ${b.format.toUpperCase()}`,
    icon: BookOpen,
    run: () => void openBookReader(b.id),
  }));

  return [...socialPlatCmds, ...socialFeedCmds, ...bookCmds, ...showCmds, ...feedCmds, ...qiaomuCmds];
}
