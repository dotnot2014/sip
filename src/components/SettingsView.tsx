/**
 * [INPUT]: SettingsReadingPanel 注册文章侧栏和音视频伴读标签。 SettingsJump 定位卡片。SipShell 分派快捷键并展开侧栏。appStore 保存返回目标。
 * [OUTPUT]: 支持搜索定位图标图鉴。搜索双击查词直达电子书偏好。可按剪藏或浏览器名称定位乔木剪藏扩展。按内容类型直达对应的标签设置。 SettingsView 提供四组设置与原位编辑。方向键选择搜索结果。回车直达卡片。
 * [POS]: 设置占据主内容区。搜索阅读进度直达排版下的试读区。Esc 先清空搜索。离开后恢复原浏览位置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, effect, keymap, Scroll, signal, Text, View, type InputRef, type ViewRef } from "nsh";
import { settingsScroller, type SettingAnchor, type SettingsFinder } from "./SettingsJump";
import { Input } from "nsh/base";
import {
  commandOpen,
  navigateSettings,
  returnFromSettings,
  settingsReturnTarget,
  settingsSection,
} from "../store/appStore";
import type { SettingsPrimarySectionId } from "../types";
import { SHOW_XHS_UI_ENTRY } from "../utils/socialMeta";
import { t } from "../utils/i18n";
import { SIP_ACCENT, SIP_LAYOUT } from "../utils/tokens";
import {
  ArrowLeft,
  ChevronRight,
  BookOpen,
  Cpu,
  Folder,
  Globe,
  Ico,
  Info,
  Keyboard,
  Link2,
  MessageCircle,
  Mic,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Rss,
  Search,
  SlidersHorizontal,
  X,
} from "./Icons";
import { SettingsAboutSection, SettingsGeneralSection } from "./SettingsAboutPanel";
import { SettingsAiPanel } from "./SettingsAiPanel";
import { SettingsAppearanceSection } from "./SettingsAppearancePanel";
import { SettingsBooksSection } from "./SettingsBooksPanel";
import { SettingsFeedsSection } from "./SettingsFeedsPanel";
import { SettingsIntegrationsPanel } from "./SettingsIntegrationsPanel";
import { SettingsObsidianSection } from "./SettingsObsidianPanel";
import { SettingsReadingSection } from "./SettingsReadingPanel";
import { SettingsShortcutsPanel } from "./SettingsShortcutsPanel";
import { SettingsSocialPanel } from "./SettingsSocialPanel";
import { SettingsVoicePanel } from "./SettingsVoicePanel";
import { isMacPlatform, SipTooltip } from "./SipTooltip";

interface NavItem {
  id: SettingsPrimarySectionId;
  label: () => string;
  icon: string;
  groupTitle?: () => string;
}

const NAV_ITEMS: NavItem[] = [
  { id: "appearance", label: () => t("settings.nav.appearance"), icon: Palette, groupTitle: () => t("settings.group.appearanceReading") },
  { id: "reading", label: () => t("settings.nav.reading"), icon: SlidersHorizontal },
  { id: "feeds", label: () => t("settings.nav.feeds"), icon: Rss, groupTitle: () => t("settings.group.contentLibrary") },
  { id: "folders", label: () => t("settings.nav.folders"), icon: Folder },
  { id: "social", label: () => t("settings.nav.social"), icon: MessageCircle },
  { id: "books", label: () => t("settings.nav.books"), icon: BookOpen },
  { id: "ai", label: () => t("settings.nav.ai"), icon: Cpu, groupTitle: () => t("settings.group.aiConnections") },
  { id: "voice", label: () => t("settings.nav.voice"), icon: Mic },
  { id: "integrations", label: () => t("settings.nav.integrations"), icon: Link2 },
  { id: "general", label: () => t("settings.nav.general"), icon: Globe, groupTitle: () => t("settings.group.system") },
  { id: "shortcuts", label: () => t("settings.nav.shortcuts"), icon: Keyboard },
  { id: "about", label: () => t("settings.nav.about"), icon: Info },
];

interface SearchEntry {
  section: SettingsPrimarySectionId;
  subTab?: string;
  target?: SettingAnchor;
  title: string;
  desc: string;
  keywords: string;
}

const SETTINGS_SEARCH_INDEX: SearchEntry[] = [
  {
    section: "appearance",
    subTab: "theme",
    target: "icons",
    get title() { return t("iconShelf.title"); },
    get desc() { return t("iconShelf.search"); },
    keywords: "app icon logo dock 应用图标 图标 图示 圖示 解鎖 解锁 歪头猫 吸管 アイコン",
  },
  {
    section: "appearance",
    subTab: "theme",
    title: "外观与主题",
    desc: "5 套主题与浅色 / 深色 / 跟随系统",
    keywords: "theme dark light appearance 主题 浅色 深色 皮肤 霜银 素纸",
  },
  {
    section: "appearance",
    subTab: "theme",
    target: "ui-fonts",
    title: "界面字体与字号",
    desc: "现代精密 / 人文书房预设、界面缩放与自定义中英/等宽字体",
    keywords: "ui font interface scale size inter wenkai mono 界面字体 字体 字号 缩放 中英混排 等宽 霞鹜文楷 思源黑体 苹方 现代精密 人文书房",
  },
  {
    section: "appearance",
    subTab: "theme",
    target: "language",
    title: "界面语言 / Interface Language",
    desc: "切换应用界面语言，即时生效",
    keywords: "language locale i18n english chinese japanese 语言 界面语言 英文 英语 中文 简体 繁體 日语 日本語 跟随系统",
  },
  {
    section: "appearance",
    subTab: "layout",
    target: "sidebar",
    title: "侧栏栏目",
    desc: "笔记、生词本、学习统计、X 书签与社交动态开关",
    keywords: "sidebar modules highlights vocab stats social 侧栏 金句 笔记 生词 统计 书房 X 书签 动态",
  },
  {
    section: "reading",
    subTab: "typography",
    title: "正文字体与排版",
    desc: "中英文字体、字号与英文偏移",
    keywords: "font size typography english 字体 英文字体 字号 偏移 排版 霞鹜 本机字体 系统字体",
  },
  {
    section: "reading",
    subTab: "typography",
    target: "article-tabs",
    get title() { return t("reader.sidebarTabs"); },
    get desc() { return t("reader.sidebarTabsHint"); },
    keywords: "article sidebar tabs cards notes 文章侧栏标签 文章右侧栏 文章伴读 卡片 笔记 显示 隐藏 文章側欄 標籤 筆記 ノート カード",
  },
  {
    section: "reading",
    subTab: "typography",
    target: "media-tabs",
    get title() { return t("media.readingTabs"); },
    get desc() { return t("media.tabsHint"); },
    keywords: "media tabs reading guide cards deep 音视频标签 伴读标签 精读 导读 卡片 问答 显示 隐藏",
  },
  {
    section: "reading",
    subTab: "bilingual",
    target: "bilingual",
    title: "外文阅读与划词翻译",
    desc: "默认双语模式、译文样式、顺序、难词标注与划词翻译引擎",
    keywords: "bilingual translate lookup google ai 双语 翻译 译文 划词 英文 难词 顺序 精翻",
  },
  {
    section: "reading",
    subTab: "bilingual",
    target: "book-lookup",
    get title() { return t("bookSelection.defaultTitle"); },
    get desc() { return t("bookSelection.defaultHint"); },
    keywords: "book epub pdf dictionary double click offline quick translation ai context 电子书 书内选文 划词浮卡 离线查词 极速翻译 AI 语境 生词",
  },
  {
    section: "reading",
    subTab: "subtitles",
    target: "subtitles",
    title: "音视频字幕与布局",
    desc: "画面叠加字幕、播客下一句、播放器布局与字幕配色样式",
    keywords: "subtitle video podcast overlay color layout 字幕 视频 播客 叠加 颜色 样式 布局 下一句 描边",
  },
  {
    section: "reading",
    subTab: "typography",
    target: "reading-progress",
    get title() { return t("readingProgress.title"); },
    get desc() { return t("readingProgress.search"); },
    keywords: "reading progress page footer scroll hidden hide percentage 阅读进度 书页式页脚 滚动时显示 隐藏 百分比 閱讀進度 頁尾 捲動 隱藏 読書の進捗 ページ下部 スクロール 非表示",
  },
  {
    section: "reading",
    subTab: "export",
    target: "selection",
    title: "选文工具栏",
    desc: "自定义划词工具栏常用/更多/隐藏按钮",
    keywords: "selection toolbar quote 选文 工具栏 划线 查词",
  },
  {
    section: "reading",
    subTab: "export",
    target: "poster",
    title: "金句海报与知识卡片",
    desc: "海报与卡片比例、张数、品牌与导出目录",
    keywords: "poster card export ratio brand 海报 卡片 导出 目录 比例 logo 品牌 张数",
  },
  {
    section: "folders",
    title: "本地文件夹与网页剪藏位置",
    desc: "添加与编辑本地 Markdown 文件夹、设置网页剪藏位置与导出笔记",
    keywords: "obsidian markdown folder local clip 本地文件夹 笔记 导出 网页剪藏 抓取",
  },
  {
    section: "integrations",
    get title() { return t("browserExtension.title"); },
    get desc() { return t("browserExtension.connect"); },
    keywords: "clipper chrome browser highlight 浏览器 扩展 插件 乔木剪藏 网页剪藏 一键连接 商店 下载 安装 连接码 X 书签",
  },
  {
    section: "feeds",
    title: "订阅分组与全类型清单",
    desc: "分组、批量整理、OPML 导入导出",
    keywords: "feeds rss opml group subscription batch bulk clean mute 订阅 分组 退订 导入 批量 清理 整理 静默 误导入",
  },
  {
    section: "feeds",
    target: "transfer",
    title: "稍后阅读迁移与全库主权导出",
    desc: "自动识别 Pocket / Instapaper / Readwise / Omnivore / Matter / Raindrop / GoodLinks / Wallabag / Texthyper 导入，以及全库 ZIP 备份",
    keywords: "pocket instapaper readwise omnivore matter raindrop goodlinks wallabag texthyper kindle zip epub import export backup 迁移 备份 导入 导出 书签",
  },
  {
    section: "social",
    subTab: "x",
    title: "X 账号、书签与官方 API",
    desc: "登录 X、管理已订阅博主、X 书签同步与官方 X API 优先开关",
    keywords: "x twitter bookmarks oauth clipper json api 书签 推文 社交",
  },
  {
    section: "social",
    subTab: "weibo",
    title: "微博登录与关注管理",
    desc: "登录微博、一键导入关注与超话、管理已订阅微博博主",
    keywords: "weibo 微博 超话 关注 导入",
  },
  {
    section: "social",
    subTab: "jike",
    title: "即刻登录与圈子管理",
    desc: "扫码登录即刻、一键导入关注与圈子、管理已订阅即友",
    keywords: "jike okjike 即刻 圈子 即友 关注",
  },
  {
    section: "social",
    subTab: "zhihu",
    title: "知乎答主与专栏",
    desc: "扫码登录知乎、管理已订阅的答主与专栏长文",
    keywords: "zhihu 知乎 答主 专栏",
  },
  {
    section: "social",
    subTab: "youtube",
    title: "YouTube 账号与频道订阅",
    desc: "登录 YouTube、一键导入订阅频道与管理已订阅频道",
    keywords: "youtube yt 油管 频道 视频 订阅 登录",
  },
  {
    section: "social",
    subTab: "bilibili",
    title: "B 站账号与 UP 主订阅",
    desc: "扫码登录 B 站、一键导入关注列表与管理已订阅 UP 主",
    keywords: "bilibili b站 哔哩哔哩 up主 视频 关注 登录",
  },
  ...(SHOW_XHS_UI_ENTRY
    ? [
        {
          section: "social" as const,
          subTab: "xiaohongshu",
          title: "小红书笔记直读",
          desc: "扫码登录小红书、粘贴单篇笔记链接直读图文与视频",
          keywords: "xiaohongshu xhs 小红书 笔记",
        },
      ]
    : []),
  {
    section: "social",
    subTab: "reddit",
    title: "Reddit 社区订阅与一键登录",
    desc: "一键登录 Reddit 后直连订阅任意 r/LocalLLaMA 等社区与用户主页",
    keywords: "reddit subreddit localllama claudeai 社区 一键登录 cookie",
  },
  {
    section: "social",
    subTab: "more",
    title: "更多开放平台与扩展",
    desc: "Bluesky、GitHub 与 Hacker News 加速模式",
    keywords: "bluesky github hn hacker news bilibili 开放平台",
  },
  {
    section: "books",
    subTab: "library",
    title: "本地书库与全站多端云同步",
    desc: "跨端同步书库、订阅、笔记与阅读记忆",
    keywords:
      "webdav icloud nutstore onedrive dropbox watch calibre kindle koreader 书库 云同步 全站同步 多端同步 windows mac 坚果云 书籍 订阅 节目 已读 收藏 金句 划线 生词 阅读记忆 字体",
  },
  {
    section: "books",
    subTab: "weread",
    title: "微信读书同步",
    desc: "配置 API Key、同步书架笔记、单书暂停/隐藏与本地书关联",
    keywords: "weread 微信读书 书架 笔记 密钥",
  },
  {
    section: "ai",
    subTab: "engines",
    title: "本机 Agent 与云端模型",
    desc: "Claude Code / Codex / OpenCode / DeepSeek / OpenRouter / Ollama 与模型搜索",
    keywords: "ai llm agent claude codex opencode gemini deepseek openrouter ollama api key 模型 并发",
  },
  {
    section: "ai",
    subTab: "scenarios",
    title: "按场景分配模型",
    desc: "为问答、精读、导读、翻译等场景分别选模型",
    keywords: "scenario routing chat deep guide translate cards bilingual chapters 场景 路由 问答 精读 导读 卡片生成 双语对照翻译 字幕翻译 章节切分 讨论速读",
  },
  {
    section: "ai",
    subTab: "automation",
    title: "AI 自动生成与后台任务",
    desc: "自动生成卡片/精读/导读、外语字幕与标题自动翻译",
    keywords: "auto generate cards deep guide subtitle 自动 生成 后台 翻译",
  },
  {
    section: "voice",
    subTab: "asr",
    title: "语音识别（转写）",
    desc: "本机离线转写模型与云端识别",
    keywords: "asr whisper cohere transcribe 转写 语音识别 离线 模型",
  },
  {
    section: "voice",
    subTab: "tts",
    title: "朗读与音色（TTS）",
    desc: "系统语音、Edge、豆包和 OpenAI 的音色、语速与试听",
    keywords: "tts voice edge doubao openai read aloud 朗读 音色 语速 试听",
  },
  {
    section: "social",
    subTab: "everyinfra",
    title: "EveryInfra 数据与检索 API",
    desc: "配置 API Key 扩充全网、新闻、学术检索与 Telegram / Threads / Medium / Google News 订阅源",
    keywords: "everyinfra 万有引擎 api key 全网搜索 新闻 学术 telegram threads medium google news 兜底",
  },
  {
    section: "integrations",
    target: "mcp",
    title: "连接 AI 助手（MCP）",
    desc: "一键复制本机 Streamable HTTP MCP 安装说明与提问示例",
    keywords: "mcp claude codex antigravity assistant 连接 助手",
  },
  {
    section: "integrations",
    target: "anki",
    title: "同步生词到 Anki",
    desc: "配置 AnkiConnect 地址与牌组名，测试连接并批量推送生词",
    keywords: "anki ankiconnect vocab 生词 牌组 同步",
  },
  {
    section: "general",
    title: "网络与代理",
    desc: "HTTP 代理、乔木 RSS 服务地址与一键网络诊断测速",
    keywords: "network proxy diagnostic rss origin 网络 代理 诊断 测速",
  },
  {
    section: "general",
    target: "youtube",
    title: "YouTube 账号（可选）",
    desc: "当代理节点触发 YouTube 机器人验证时，在本机登录 YouTube 用于播放与转写",
    keywords: "youtube login account cookie bot 油管 登录 账号 验证 机器人",
  },
  {
    section: "general",
    target: "storage",
    title: "本地缓存与数据目录",
    desc: "清理图片和微信读书缓存、打开数据目录",
    keywords: "cache clear data dir finder explorer 缓存 清理 目录 访达 资源管理器",
  },
  {
    section: "appearance",
    subTab: "layout",
    target: "density",
    title: "信息流列表样式",
    desc: "缩略图、摘要与列表密度",
    keywords: "列表 密度 封面 紧凑 摘要 thumbnail compact summary list",
  },
  {
    section: "reading",
    subTab: "typography",
    target: "prefetch",
    title: "后台预加载",
    desc: "提前加载下 2 篇正文与译文，翻页更快",
    keywords: "预热 预取 离线 预加载 加速 预读 prefetch preload",
  },
  {
    section: "integrations", target: "doctor",
    title: "Sip Doctor 健康自检",
    desc: "检查数据库、资源和服务状态，复制诊断报告",
    keywords: "诊断 检查 健康 报告 diagnostics repair doctor",
  },
  {
    section: "general", target: "bilibili",
    title: "B 站账号（可选）",
    desc: "检查本机的哔哩哔哩登录状态",
    keywords: "B站 bilibili 哔哩哔哩 登录",
  },
  {
    section: "shortcuts",
    title: "全局与应用内快捷键",
    desc: "自定义系统级全局快捷键录制（含静默剪藏）、冲突检测与互换、应用内快捷键速查",
    keywords: "shortcut hotkey global clip 快捷键 全局 剪藏 静默剪藏 全局剪藏 录制 ⌘⌥O ⌘⌥R ⌥⇧S ⌘V ⌘K",
  },
  {
    section: "about",
    title: "关于 Sip 与增量更新",
    desc: "检查增量更新、更新日志、使用指南、公众号与赞赏支持",
    keywords: "about update changelog onboarding guide qr 关于 更新 版本 日志 指南 公众号 赞赏",
  },
];

export function SettingsView(props: {
  navigationVisible: boolean;
  toggleNavigation: () => void;
  editSidebar: () => void;
  register: (finder: SettingsFinder | null) => void;
}) {
  const searchQuery = signal("");
  const index = signal(0);
  const focused = signal(false);
  const composing = signal(false);
  const currentMeta = () => NAV_ITEMS.find(n => n.id === settingsSection()) ?? NAV_ITEMS[0];
  const content = settingsScroller();
  let input: InputRef | null = null;
  const rows = new Map<number, ViewRef>();
  const mac = isMacPlatform();
  const searchHits = computed(() => {
    const q = searchQuery().trim().toLowerCase();
    if (!q) return [];
    const tokens = q.split(/\s+/).filter(Boolean);
    return SETTINGS_SEARCH_INDEX.filter(item => {
      const hay = `${item.title} ${item.desc} ${item.keywords}`.toLowerCase();
      return tokens.every(term => hay.includes(term));
    }).sort((a, b) => Number(b.title.toLowerCase().includes(q)) - Number(a.title.toLowerCase().includes(q)));
  });

  function edit(q: string) {
    searchQuery.set(q);
    index.set(0);
  }
  function jumpTo(entry: SearchEntry) {
    input?.blur();
    edit("");
    navigateSettings(entry.section, entry.subTab);
    content.show(entry.target);
  }
  function focus() {
    input?.focus();
    input?.setSelection(0, searchQuery().length);
  }
  props.register({
    focus,
    cancel: () => {
      if (!searchQuery()) return false;
      edit("");
      input?.focus();
      return true;
    },
  });
  cleanup(() => props.register(null));

  function step(delta: number) {
    const n = searchHits().length;
    if (!n) return;
    const next = (index() + delta + n) % n;
    index.set(next);
    rows.get(next)?.reveal({ vertical: "nearest", animated: false });
  }
  effect(() => {
    if (!focused() || composing() || commandOpen()) return;
    return keymap.bind({ down: () => step(1), up: () => step(-1), "mod+f": focus },
      { when: "always", repeat: true });
  });

  return (
    <View class="flex-1 bg-background flex-col overflow-hidden">
      {/* Top Drag-Safe Page Header */}
      <View
        desktop={{ windowDrag: true }}
        class="flex-row items-center justify-between px-6 border-b border-border bg-background"
        style={{
          height: SIP_LAYOUT.TOP_BAR_H,
          paddingLeft: props.navigationVisible ? 20 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
        }}
      >
        <View class="flex-row items-center gap-2.5">
          <View
            testID="settings-navigation"
            onPress={props.toggleNavigation}
            role="button"
            accessibilityLabel={props.navigationVisible ? t("common.collapseSidebar") : t("common.expandSidebar")}
            tooltip={<SipTooltip label={() => (props.navigationVisible ? t("common.collapseSidebar") : t("common.expandSidebar"))} />}
            style={{ cursor: "pointer" }}
            class="p-2 rounded-md hover:bg-accent active:opacity-75"
          >
            <Ico
              icon={props.navigationVisible ? PanelLeftClose : PanelLeftOpen}
              size={15}
              class="text-muted-foreground"
            />
          </View>
          <Text class="text-[13px] text-muted-foreground">{t("settings.title")}</Text>
          <Ico icon={ChevronRight} size={13} class="text-muted-foreground" />
          <Text testID="settings-current" class="text-[15px] font-semibold text-foreground line-clamp-1">{currentMeta().label()}</Text>
        </View>
        <If when={() => Boolean(settingsReturnTarget())}>
          <View
            testID="settings-back-btn"
            role="button" accessibilityLabel={t("common.backToBrowse")}
            onPress={() => void returnFromSettings()}
            tooltip={
              <SipTooltip
                label={() => {
                  const target = settingsReturnTarget();
                  const label = target?.preview?.title || target?.title || target?.point.channel.label || t("common.originalPage");
                  return t("common.returnTo", { label });
                }} shortcut="Esc"
              />
            }
            style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H }}
            class="flex-row items-center gap-1.5 rounded-lg border border-border bg-card hover:bg-accent active:opacity-75 px-2.5"
          >
            <Ico icon={ArrowLeft} size={13.5} class="text-foreground" />
            <Text class="text-[12px] font-medium text-foreground">{t("common.backToBrowse")}</Text>
          </View>
        </If>
      </View>

      {/* 2-Column Settings Body: Searchable 4-Group Rail + Clean White Canvas */}
      <View class="flex-1 flex-row overflow-hidden">
        {/* Left Category Rail */}
        <View
          class="border-r border-border bg-sidebar flex-col"
          style={{ width: 214, flexShrink: 0 }}
        >
          {/* Rail Search Box */}
          <View class="px-3 pt-3.5 pb-3">
            <View style={{ height: 34 }} class={focused()
              ? "flex-row items-center gap-2 rounded-lg border border-sip-dot/35 bg-background px-2.5"
              : "flex-row items-center gap-2 rounded-lg border border-border bg-card px-2.5"}>
              <Ico icon={Search} size={14} class="text-muted-foreground" />
              <Input
                testID="settings-search-input"
                ref={ref => { input = ref; }}
                accessibilityLabel={t("settings.searchPlaceholder")}
                value={searchQuery()}
                placeholder={t("settings.searchPlaceholder")}
                onChange={e => edit(e.value)}
                onFocus={() => focused.set(true)}
                onBlur={() => { focused.set(false); composing.set(false); }}
                onCompositionChange={e => composing.set(e.composing)}
                onSubmit={() => {
                  const hit = searchHits()[index()];
                  if (hit && !composing()) jumpTo(hit);
                }}
                class="flex-1 min-w-0 text-[12.5px] text-foreground"
              />
              <If when={searchQuery().length > 0} else={
                <If when={!focused()}>
                  <Text class="text-[11px] text-muted-foreground">{mac ? "⌘F" : "Ctrl F"}</Text>
                </If>
              }>
                <View testID="settings-search-clear" role="button" onPress={() => { edit(""); input?.focus(); }}
                  accessibilityLabel={t("common.clearSearch")}
                  style={{ width: 23, height: 23, cursor: "pointer" }}
                  class="items-center justify-center rounded-md hover:bg-accent active:opacity-75">
                  <Ico icon={X} size={13} class="text-muted-foreground" />
                </View>
              </If>
            </View>
          </View>

          <Scroll smoothWheel class="flex-1" contentClass="px-3 pb-8 gap-0.5">
            <If
              when={searchQuery().trim().length === 0}
              else={
                <View class="gap-1 pt-1">
                  <If
                    when={searchHits().length > 0}
                    else={
                      <View class="px-2 py-6 items-center">
                        <Text class="text-[11.5px] text-muted-foreground text-center">
                          {t("settings.searchEmpty", { query: searchQuery() })}
                        </Text>
                      </View>
                    }
                  >
                    <Each of={searchHits()}>
                      {(hit, idx) => (
                        <View
                          testID={`settings-search-hit-${idx()}`}
                          ref={ref => { rows.set(idx(), ref); }}
                          onPress={() => jumpTo(hit())}
                          role="button" accessibilityLabel={hit().title}
                          accessibilityState={{ selected: index() === idx() }}
                          style={{ cursor: "pointer" }}
                          class={index() === idx()
                            ? "rounded-lg bg-sip-dot/10 px-2.5 py-2 gap-1 active:opacity-80"
                            : "rounded-lg hover:bg-accent px-2.5 py-2 gap-1 active:opacity-80"}
                        >
                          <Text class="text-[12.5px] font-medium text-foreground line-clamp-1">
                            {hit().title}
                          </Text>
                          <Text class="text-[11.5px] leading-[16px] text-muted-foreground line-clamp-2">
                            {hit().desc}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </If>
                </View>
              }
            >
              <Each of={NAV_ITEMS}>
                {(item) => {
                  const active = () => settingsSection() === item().id;
                  return (
                    <View>
                      <If when={Boolean(item().groupTitle)}>
                        <Text
                          class="px-3 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground"
                          style={{ paddingTop: item().id === "appearance" ? 2 : 12 }}
                        >
                          {item().groupTitle?.()}
                        </Text>
                      </If>
                      <View
                        testID={`settings-nav-${item().id}`}
                        onPress={() => { navigateSettings(item().id); content.show(); }}
                        role="button" accessibilityLabel={item().label()}
                        accessibilityState={{ selected: active() }}
                        style={{ height: 35, cursor: "pointer" }}
                        class={
                          active()
                            ? "flex-row items-center gap-2.5 rounded-lg bg-sip-dot/10 border border-transparent px-3 active:opacity-80"
                            : "flex-row items-center gap-2.5 rounded-lg border border-transparent px-3 hover:bg-accent active:opacity-80"
                        }
                      >
                        <Ico
                          icon={item().icon}
                          size={14}
                          class={active() ? SIP_ACCENT.text : "text-muted-foreground"}
                        />
                        <Text
                          class={
                            active()
                              ? "text-[13px] font-semibold text-foreground"
                              : "text-[13px] text-foreground/80"
                          }
                        >
                          {item().label()}
                        </Text>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </If>
          </Scroll>
        </View>

        {/* Right Scrollable Settings Content */}
        <Scroll ref={content.ref} testID="settings-content" smoothWheel class="flex-1 bg-background" contentClass="px-6 py-5 items-center">
          <View class="w-full gap-5" style={{ maxWidth: 760 }}>
            <If when={settingsSection() === "appearance"}>
              <SettingsAppearanceSection editSidebar={props.editSidebar} />
            </If>
            <If when={settingsSection() === "reading"}>
              <SettingsReadingSection />
            </If>
            <If when={settingsSection() === "feeds"}>
              <SettingsFeedsSection />
            </If>
            <If when={settingsSection() === "folders"}>
              <SettingsObsidianSection />
            </If>
            <If when={settingsSection() === "social"}>
              <SettingsSocialPanel />
            </If>
            <If when={settingsSection() === "books"}>
              <SettingsBooksSection />
            </If>
            <If when={settingsSection() === "ai"}>
              <SettingsAiPanel />
            </If>
            <If when={settingsSection() === "voice"}>
              <SettingsVoicePanel />
            </If>
            <If when={settingsSection() === "integrations"}>
              <SettingsIntegrationsPanel />
            </If>
            <If when={settingsSection() === "general"}>
              <SettingsGeneralSection />
            </If>
            <If when={settingsSection() === "shortcuts"}>
              <SettingsShortcutsPanel />
            </If>
            <If when={settingsSection() === "about"}>
              <SettingsAboutSection />
            </If>
          </View>
        </Scroll>
      </View>
    </View>
  );
}
