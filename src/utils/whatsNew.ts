/**
 * [INPUT]: i18n 提供四语说明。nsh/updater 提供运行包和外壳版本。updater 提供发布页地址。
 * [OUTPUT]: 0.5.7 说明按需订阅、公众号、节目来源、原生 Markdown 修复与全局交互优化。changelogThrough 按版本筛选离线记录。安装提示和手动查看共用四语说明。
 * [POS]: 设置页与 appStore 共用离线版本记录。热更缓存只覆盖匹配的更新提示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { runningPackage, shellInfo } from "nsh/updater";
import { t } from "./i18n";
import { SIP_RELEASES_URL } from "./updater";

export interface ChangelogEntry {
  ver: string;
  date: string;
  notes: readonly string[];
}

const BUNDLED_CHANGELOG: readonly ChangelogEntry[] = [
  {
    ver: "v0.5.7",
    date: "2026-12-26",
    get notes() {
      return [t("release057.blogs"), t("release057.wechat"), t("release057.media"), t("release057.runtime"), t("release057.fluid")];
    },
  },
  {
    ver: "v0.5.6",
    date: "2026-12-26",
    get notes() {
      return [t("release056.icons"), t("release056.chat"), t("release056.image"), t("release056.feeds"), t("release056.clips")];
    },
  },
  {
    ver: "v0.5.5",
    date: "2026-12-25",
    get notes() {
      return [
        t("release055.markup"),
        t("release055.study"),
        t("release055.books"),
        t("release055.pinterest"),
        t("release055.reading"),
      ];
    },
  },
  {
    ver: "v0.5.4",
    date: "2026-12-24",
    get notes() {
      return [
        t("release054.pinterest"),
        t("release054.vision"),
        t("release054.sources"),
        t("release054.shelf"),
        t("release054.reading"),
      ];
    },
  },
  {
    ver: "v0.5.3",
    date: "2026-12-24",
    get notes() {
      return [
        t("release053.everyinfra"),
        t("release053.youtube"),
        t("release053.scan"),
        t("release053.research"),
        t("release053.updates"),
      ];
    },
  },
  {
    ver: "v0.5.2",
    date: "2026-12-24",
    get notes() {
      return [
        t("release052.study"),
        t("release052.reading"),
        t("release052.unread"),
        t("release052.switch"),
        t("release052.video"),
      ];
    },
  },
  {
    ver: "v0.5.1",
    date: "2026-12-22",
    get notes() {
      return [t("release051.brief"), t("release051.feed"), t("release051.video")];
    },
  },
  {
    ver: "v0.5.0",
    date: "2026-12-22",
    // -- 切换语言后再打开关于页时，按当前语言读取说明。 --
    get notes() {
      return [
        t("release050.brief"),
        t("release050.imports"),
        t("release050.books"),
        t("release050.notes"),
        t("release050.linux"),
      ];
    },
  },
  {
    ver: "v0.4.9",
    date: "2026-12-21",
    notes: [
      "开源免费字体库扩充至 43 款（涵盖宋体、楷体、黑体、圆体及英文衬线/无衬线与等宽），附离线字样预览并支持一键按需添加",
      "新增界面字体与字号缩放设置（内置「现代精密 / 人文书房」双预设），重构「外观与界面」「阅读与输出」子标签并升级全站丝滑微动效与双色图标动态反馈",
      "音视频随听字幕新增下一句预读开关与伴读任务进行态指示，并完整囊括网页剪藏与本地 Markdown 双语对照及三端伴读轻胶囊统一",
      "强化 Cohere 与 CrispASR 本地离线转写容错（遇超长或截断自动静音二分恢复、并行失败自动切单进程兜底），修复讲解视频百分比与日期字幕高亮",
    ],
  },
  {
    ver: "v0.4.8",
    date: "2026-12-21",
    notes: [
      "剪藏与导入整合为「全部 / 文章 / 音视频」三栏，新剪藏按时间置顶并实时刷新",
      "文章与音视频伴读栏支持左右互换与标签独立开关，专注阅读默认支持 ⌥F / Alt+F（可在设置自定义）并新增平滑过渡动效",
      "播客双栏新增随听双语字幕与校准跳句，每日简报支持后台补译中文，阅读进度支持页脚/滚动切换与回顶返回原段",
      "新增字体管理器，支持管理常用与本机导入字体，并可在线预览、按需添加开源中文字体",
      "五类 A4 PDF 导出沿用当前阅读字体并修复中文复制与检索，优化多屏剪藏提示、公众号去重与分镜渲染稳定性",
    ],
  },
  {
    ver: "v0.4.7",
    date: "2026-12-21",
    notes: [
      "Windows 启动时只查找本机 AI 工具，不再运行它们。CLI 更新改为在设置中手动检查，取消全局提醒。",
      "修复 Windows 导出 A4 PDF、助手弹出终端和 MCP 分块请求断连。Windows 与 Linux 回收本地文章失败时保留原文和列表记录。",
      "修复公众号深色黑字、PDF 页首裁切和 TXT、Markdown、HTML 正文解析错误。支持多本拖入，重导同一文件可修复失效路径。",
      "新增 1,116 个博客与通讯源、75 档播客和 47 个视频频道，支持分批浏览、筛选与试读。",
      "文章和日报视频新增 6 种拍法。下载可选画质、字幕和字体，预览本集双语字幕。分阶段显示传输、合并和烧录进度。",
    ],
  },
  {
    ver: "v0.4.6",
    date: "2026-12-21",
    notes: [
      "统一图片、社交视频与音视频播放器的原生右键菜单，支持一键复制原图、下载保存及右下角实时下载进度浮条",
      "扩展多平台节目历史回溯，支持 B 站、TED、播客与小宇宙分页加载与后台全量拉取",
      "升级 Hacker News 深度讨论阅读与流式总结，支持按层次抽样评论并实时逐字呈现结论与原文核查",
      "加速本地离线转写（Cohere / CrispASR 自适应并行）并新增 AI 上下文字幕校对，同步增强 WebDAV 订阅同步与讲解视频字幕断行保护",
      "全面升级 23 款本机 AI CLI 客户端运行时（接入 OAR 统一文本通信层），优化进程隔离、取消响应与退出清理",
    ],
  },
  {
    ver: "v0.4.5",
    date: "2026-12-20",
    notes: [
      "新增独立高速原生命令行工具 sip CLI（随 App 打包签名，支持流式 AI 总结、跨模态检索、抓取剪藏与自然语言路由）",
      "升级内嵌 Sip MCP Server 至 40+ 项全能跨模态工具，支持多平台并发检索、深度研究、翻译与卡片管道",
      "新增「设置 › 快捷键」全局快捷键录制与冲突互换，配备后台静默剪藏非激活桌面悬浮 HUD 反馈",
      "重构文章右键菜单并支持本地剪藏文章安全移入废纸篓，优化记忆闪现阅读返回体验并移除侧栏设置数字角标",
    ],
  },
  {
    ver: "v0.4.4",
    date: "2026-12-19",
    notes: [
      "新增 YouTube 频道全量历史一键拉取，升级 Hacker News 原文正文与 YouTube 字幕摘要双核精读",
      "重构侧栏导航与模块显隐自定义，支持极简分组/星标置顶、空分区自动收起及播客视频一键全标已看已听",
      "接入 23 款本机 Coding Agent 自动更新提醒与一键升级；AI 登录过期或配置异常时在错误卡、活动中心与提示条提供「去重新登录」直达对应服务商",
      "精修讲解视频窄屏双语字幕换段、固定角标对比度与日报 8 种风格重绘，加固 ChatGPT 账号令牌刷新与跨平台同步稳定性",
    ],
  },
  {
    ver: "v0.4.3",
    date: "2026-12-19",
    notes: [
      "扩展 8 种原创讲解视频风格并推出可视化生成配置面板，支持换风格保留事实与配音，优化双语长句字幕排版",
      "升级记忆闪电多源召回与智能精排，新增跨栏目文章与音视频混编 EPUB 3 电子书制作及一键推送 Kindle",
      "新增 16 种稍后阅读格式一键迁移与全库 ZIP 备份，强化正文划线锚点多级匹配可靠性",
      "升级 macOS 与 Windows 原生独立登录窗口（自动继承代理并展示加载诊断），将本地模型扫描移至后台加速冷启动",
    ],
  },
  {
    ver: "v0.4.2",
    date: "2026-12-19",
    notes: [
      "用 J / K 连续翻篇更流畅。按 ⌘F 查找文章，快速换词时只显示最新结果。",
      "只把筛选结果标为已读。批量整理订阅时可单独重试失败项，退订后仍能查阅收藏和笔记原文。",
      "超过 48 段的长文也能双语对照，重试只补缺段。修复 B 站翻译的输出上限和段落错位问题。",
      "让讲解视频跟随旁白切镜，改善双语字幕和图片取景，单帧异常时优先重试当前镜头。",
      "在 macOS 上关闭窗口后，点击 Dock 图标即可回到原来的阅读界面。",
    ],
  },
  {
    ver: "v0.4.1",
    date: "2026-12-19",
    notes: [
      "连接乔木剪藏 1.20.0（需等待 Chrome 商店审核通过并更新扩展），把网页和划线送到 Sip。配对后，点 X 书签即可同步，随时可在扩展设置中关闭。",
      "将文章和每日简报制作成讲解视频，编辑分镜、素材与字幕，导出早报音频。",
      "在活动中心回看任务与 AI 作品，整理阅读记忆、笔记和标签。",
      "切换简体中文、繁体中文、英语或日语，使用新版引导和阅读工具。",
      "在设置中管理后台下载、退出安装和抢先体验更新。",
    ],
  },
  {
    ver: "v0.4.0",
    date: "2026-12-18",
    notes: [
      "零等待静默预热（Speculative Prefetch）：停留当前文章 800ms 后后台自动预取列表下 2 篇全文抽取与首屏双语译文，按 J 切换下一篇 0 毫秒秒开、双语秒出。",
      "全局快捷键静默剪藏（Jot 风格）：在微信、Chrome、X 或任意应用复制链接或段落，按下全局快捷键（默认 ⌥⇧S，可在设置页自定义）即后台静默抓取网页全文、收入音视频待听或保存随手闪念，不打断当前工作。",
      "今日早报语音全面升级：重构为播客化自然口播串讲稿，新增全局常驻迷你播控条支持切页不断播、声文同步高亮对应卡片，听到感兴趣的话题一键暂停并直达原文精读。",
      "主动记忆闪电（Active Recall）：阅读时命中跨模态历史笔记（播客、电子书、旧文、Obsidian），顶栏克制浮现记忆闪电胶囊；支持一键直达播客原声或原出处，以及带着旧摘录向 AI 发起「对照追问」。",
      "TED 演讲与本机/通用链接视听引擎：新增 TED 原生发现与双语字幕精读、本地音视频文件直拖转写、离线「初见细品」30 秒高光体验、智能正文完整性补抓以及多项界面与稳定性打磨。",
    ],
  },
  {
    ver: "v0.3.9",
    date: "2026-12-18",
    notes: [
      "PDF 精读与双语引擎全面升级：引入对象级深色/纸张配色（保留 RGB 图片原色）与透明组渲染提速补丁、24 页 LRU 缓存与零白屏缩放；新增「原文 · 对照 · 重排 · 译文」四视图、180ms 停稳对齐、文内引用悬停预览与返回原处、Option 框选图表批注、⌘Z 批注撤销，以及兼容 macOS 预览的无损批注 PDF 增量导出与按需 67MB 本地深度版面模型。",
      "可溯源 AI 伴读与推理过程折叠：支持 `[S1]` 原文编号实时点击回跳并脉冲高亮原文（严格防幻觉过滤），`<think>` 推理过程自动折叠展示，复制与存笔记更干净。",
      "微信公众号订阅与探索发现重构：集成 BestBlogs 精选公众号目录并修复公众号抓取与登录态同步，模块化重构探索发现资讯/书城/社交与订阅管理视图。",
      "智能信息流排序与杂志化每日简报：引入本地信息流排序引擎优化推荐相关度与时效平衡，每日简报升级为杂志化精读排版。",
      "云同步与日常交互打磨：新增分组删除/重命名墓碑防止多端同步复活空目录，后台自动同步改为静默无打扰；Cmd+K 空态精简为 6 条最高频入口，新增 AI 阅读记忆与更新特性弹窗。",
    ],
  },
  {
    ver: "v0.3.8",
    date: "2026-12-17",
    notes: [
      "全新「今日细品」每日 3+10 杂志简报：结合本机阅读画像每日编排 3 篇必精读 + 10 条事件聚类速览与旧知回温，支持往期合订本翻期与一键「听早报」连贯语音播报。",
      "全站多端云同步：同时支持免密码本机云盘文件夹（iCloud / OneDrive / 坚果云本地盘）与 WebDAV，覆盖电子书、订阅分组、音视频节目、已读收藏、跨模态金句、生词本与 AI 阅读记忆 7 大数据域并支持按需开关。",
      "AI 讲解视频引擎大幅升级：内置 6 套大师色板、Vox 原文真迹微距镜头、零依赖程序化转场音效与 4 套氛围 BGM 自动 Ducking 混音、亚秒级离屏体检自动热修补与 Hero Frame 封面精准截取。",
      "电子书精读体验升级：新增锚定式原地轻量词卡（双击英文单词/生词虚线秒查词、收生词、翻译与存双语划线）、EPUB/TXT 整章内联双语对照，以及 EPUB/CBZ 5 级内嵌封面自动提取。",
      "全新四季交互式使用指南与原生优先增量自动更新：支持播客双语试听、海外资讯试读、主题明暗实时对照，以及实时字节进度条、可取消下载与 GitHub 手动下载兜底。",
    ],
  },
  {
    ver: "v0.3.7",
    date: "2026-12-16",
    notes: [
      "新增 B 站原生视听引擎与一键登录：支持扫码登录 B 站、一键导入我的关注列表、WBI 搜索 UP 主与单视频、订阅 UP 主节目更新，以及原生高清视频播放、B 站官方/AI 字幕拉取与音频下载转写精读。",
      "完善 YouTube 账号与搜索闭环：支持一键导入我的 YouTube 订阅频道、频道与单条视频双模式搜索，并在代理触发校验时自动复用本机 WebKit 登录态。",
      "设置中心「社交平台」新增 YouTube 与 B 站一级标签页，Cmd+K 全局搜索与探索发现同步接入双平台实时检索并统一为「整行预览 + 一键订阅」交互。",
      "多项体验与稳定性打磨：AI 信息图卡片与问答体验增强、本地文件夹与书籍元数据导入优化、社交与音频流稳定性提升。",
    ],
  },
  {
    ver: "v0.3.6",
    date: "2026-12-15",
    notes: [
      "全新三层网页正文提取引擎：站点特化提取器（微信/GitHub/Substack/arXiv）+ 纯 Rust HTML5 DOM 解析（dom_smoothie）+ macOS 离屏 WKWebView 内嵌 Defuddle 兜底，彻底告别正文提取乱码与属性泄漏。",
      "文章外链右键新增「抓取」：一键将任意外部链接保存为本地图文 Markdown（自动下载配图），侧栏呼吸高亮 +1 动画标出落点并支持「立即查看」。",
      "设置拆分「订阅管理」与「本地文件夹」独立 Tab；支持浏览修改已有本地文件夹路径与自定义网页剪藏位置，本地剪藏在侧栏靠前展示。",
      "全新 4 步交互式欢迎引导（Onboarding）：支持实时试切 5 套主题与明暗模式、查看 AI 与离线转写就绪态及高频快捷键。",
      "英文精读支持难词高亮标注与长难句解析；新增 AntV Infographic 信息图卡片、对话生图与活动中心历史记录。",
    ],
  },
  {
    ver: "v0.3.5",
    date: "2026-12-15",
    notes: [
      "纯客户端 AI 讲解视频生成（HTML/SVG 自由舞台 + TTS 配音 + 双语字幕 + VideoToolbox 硬件封装 MP4）。",
      "对话内直接生图与 AI Artifact 交互卡片、Magpie 模型选择器、统一 TTS 朗读控制条与词光（Word Atlas）富媒体词典。",
    ],
  },
  {
    ver: "v0.3.4",
    date: "2026-12-14",
    notes: [
      "卡片工具栏与小红书知识卡片 AI 提炼引擎升级，支持流式容错解析与防盗链图片加载。",
      "优化本机字体检索、中英文字体分离与阅读排版细节。",
    ],
  },
  {
    ver: "v0.3.2",
    date: "2026-12",
    notes: [
      "全新「知识本」统一工作台：金句与海报、生词与闪卡、跨模态学习统计与 24 小时生物钟整合于一处。",
      "全应用 5 套主题色系深度校准、零悬停/选中抖动体验优化与 Cmd+K 跨模态即时搜索升级。",
      "支持 X / 微博 / 即刻 / 知乎原生登录与关注批量导入、Hacker News 双轨加速与 iCloud / 坚果云 / WebDAV 书库双向云同步。",
    ],
  },
  {
    ver: "v0.2.0",
    date: "2026-12",
    notes: [
      "随机漫步一次遇见一条书摘、文章、播客或生词。英文内容可切换原文和译文。",
      "本地书架和微信读书并排切换。拖动分栏看书摘，点击复制或制作金句海报。",
      "在「频道与播客」查看全部音视频。双击视频全屏，按频道记住倍速，精读支持朗读。",
      "在字幕区切换引擎重新识别。支持停止识别，Cohere 识别时还可暂停和继续。",
      "在「网络与通用」清理图片和微信读书缓存。",
    ],
  },
  {
    ver: "v0.1.0",
    date: "2026-12",
    notes: [
      "原生 NSH 0.9 + Rust 架构，整合乔木 RSS 精选、个人 RSS/OPML、1,342 独立博客、视频/播客精听与本地电子书（EPUB / PDF / MOBI / AZW3 / MD / TXT）阅读引擎。",
      "全量电子书能力：Foliate/PDF.js 离线引擎、12 套纸张主题、霞鹜文楷/思源/朱雀仿宋字体、AI 伴读 Markdown 流式问答、句级 TTS 高亮跟随、Finder 拖入导入、Calibre 与 Kindle 无线传书。",
      "原生 macOS 视觉打磨：NSVisualEffectView 毛玻璃侧栏与浮层、统一 48px 顶栏基准线、红绿灯安全区适配与极简三段式侧边栏。",
      "新增「为你推荐」纯本地隐私算法栏目（跨文章/视听/电子书 TF-IDF + MMR 多样性 + 15% 探索）及 GitHub Releases 双轨增量在线更新通道。",
    ],
  },
];

export interface RuntimeVersionInfo {
  version: string;
  build?: number;
  kind: "app" | "pkg";
  releaseKey: string;
}

export interface PendingUpdateCache {
  version: string;
  build?: number;
  kind: "app" | "pkg";
  notes?: string | null;
  url?: string | null;
  savedAt: number;
}

export interface UpdateNoticePayload {
  version: string;
  build?: number;
  releaseKey: string;
  date?: string;
  kind: "app" | "pkg";
  notes: string[];
  releaseUrl: string;
  source: "ota" | "bundled" | "manual";
}

export interface PostUpdateDecision {
  action: "init-silent" | "none" | "show-card" | "show-toast";
  nextSeenKey: string;
  payload?: UpdateNoticePayload;
  clearPending: boolean;
}

export function normalizeVersion(raw: string): string {
  return String(raw ?? "").trim().replace(/^[vV]+/, "");
}

export function buildReleaseKey(version: string, build?: number | null): string {
  const ver = normalizeVersion(version) || "0.0.0";
  if (typeof build === "number" && Number.isFinite(build) && build > 0) {
    return `${ver}#${Math.floor(build)}`;
  }
  return ver;
}

export function buildTagReleaseUrl(version: string, fallbackUrl?: string | null): string {
  const cleaned = String(fallbackUrl ?? "").trim();
  if (cleaned.startsWith("https://") || cleaned.startsWith("http://")) {
    return cleaned;
  }
  const ver = normalizeVersion(version);
  if (!ver) return SIP_RELEASES_URL;
  return `https://github.com/joeseesun/sip/releases/tag/v${ver}`;
}

export function parseReleaseNotes(raw?: string | null, maxItems = 5): string[] {
  if (!raw) return [];
  const lines = String(raw)
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Skip markdown headings, horizontal rules, HTML comments, and diff/compare footers
    if (/^#{1,6}\s+/.test(trimmed)) continue;
    if (/^[-*_]{3,}$/.test(trimmed)) continue;
    if (/^<!--/.test(trimmed)) continue;
    if (/^Full Changelog:/i.test(trimmed)) continue;

    const cleaned = trimmed
      .replace(/^([-*•+]|\d+[.)、])\s+/, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .trim();

    if (cleaned.length < 2) continue;
    if (!out.includes(cleaned)) {
      out.push(cleaned);
    }
    if (out.length >= maxItems) break;
  }
  return out;
}

export function findBundledChangelog(version: string): ChangelogEntry | null {
  const target = normalizeVersion(version);
  if (!target) return null;
  for (const item of BUNDLED_CHANGELOG) {
    if (normalizeVersion(item.ver) === target) {
      return item;
    }
  }
  return null;
}

export function resolveCurrentRuntimeVersion(
  readPackage = runningPackage,
  readShell = shellInfo,
): RuntimeVersionInfo {
  let pkg: { version: string; build: number } | null = null;
  // -- 无原生运行时，回退到已发布版本，避免把候选说明当成本版。 --
  let shell: { version: string; build?: number } = { version: "0.5.1", build: 32 };
  try {
    const p = readPackage();
    if (p && p.version) {
      pkg = { version: p.version, build: p.build };
    }
  } catch {
    pkg = null;
  }
  try {
    const s = readShell();
    if (s && s.version) {
      shell = { version: s.version, build: s.build ?? undefined };
    }
  } catch {
    // 无原生外壳时沿用上面的版本。
  }

  if (pkg) {
    const ver = normalizeVersion(pkg.version);
    return {
      version: ver,
      build: pkg.build,
      kind: "pkg",
      releaseKey: buildReleaseKey(ver, pkg.build),
    };
  }
  const ver = normalizeVersion(shell.version);
  return {
    version: ver,
    build: shell.build,
    kind: "app",
    releaseKey: buildReleaseKey(ver, shell.build),
  };
}

// -- 设置页列出已发布的历史。预发布包只展示更早的正式版。 --
export function changelogThrough(version: string): readonly ChangelogEntry[] {
  const current = /^(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?(?:\+[\w.-]+)?$/.exec(normalizeVersion(version));
  if (!current) return [];
  return BUNDLED_CHANGELOG.filter((item) => {
    const parts = normalizeVersion(item.ver).split(".");
    const diff = parts.map((part, i) => Number(part) - Number(current[i + 1])).find((n) => n !== 0);
    return diff === undefined ? !current[4] : diff < 0;
  });
}

export const CHANGELOG_ITEMS = changelogThrough(resolveCurrentRuntimeVersion().version);

function doesPendingMatchCurrent(
  pending: PendingUpdateCache | null,
  current: RuntimeVersionInfo,
): pending is PendingUpdateCache {
  if (!pending) return false;
  if (normalizeVersion(pending.version) !== normalizeVersion(current.version)) {
    return false;
  }
  if (
    typeof pending.build === "number" &&
    pending.build > 0 &&
    typeof current.build === "number" &&
    current.build > 0 &&
    pending.build !== current.build
  ) {
    return false;
  }
  return true;
}

export function evaluatePostUpdateNotice(input: {
  current: RuntimeVersionInfo;
  lastSeenKey: string | null;
  pending: PendingUpdateCache | null;
}): PostUpdateDecision {
  const { current, lastSeenKey, pending } = input;
  const nextSeenKey = current.releaseKey;

  // Fresh install: record baseline silently and never interrupt onboarding/first read.
  if (!lastSeenKey) {
    return {
      action: "init-silent",
      nextSeenKey,
      clearPending: Boolean(pending),
    };
  }

  if (lastSeenKey === nextSeenKey) {
    return {
      action: "none",
      nextSeenKey,
      clearPending: Boolean(pending && doesPendingMatchCurrent(pending, current)),
    };
  }

  const bundled = findBundledChangelog(current.version);

  // Prefer OTA cached notes when available and matching current version/build.
  if (doesPendingMatchCurrent(pending, current)) {
    const otaNotes = parseReleaseNotes(pending.notes, 5);
    if (otaNotes.length > 0) {
      return {
        action: "show-card",
        nextSeenKey,
        clearPending: true,
        payload: {
          version: current.version,
          build: current.build,
          releaseKey: current.releaseKey,
          date: bundled?.date,
          kind: pending.kind,
          notes: otaNotes,
          releaseUrl: buildTagReleaseUrl(current.version, pending.url),
          source: "ota",
        },
      };
    }
  }

  // Fallback to bundled changelog notes (works 100% offline & for DMG installs).
  const highlights = bundled?.notes.slice(0, 5);
  if (highlights?.length) {
    return {
      action: "show-card",
      nextSeenKey,
      clearPending: Boolean(pending),
      payload: {
        version: current.version,
        build: current.build,
        releaseKey: current.releaseKey,
        date: bundled?.date,
        kind: current.kind,
        notes: highlights,
        releaseUrl: buildTagReleaseUrl(current.version),
        source: "bundled",
      },
    };
  }

  // Minor hotfix without highlights: degrade to a lightweight toast.
  return {
    action: "show-toast",
    nextSeenKey,
    clearPending: Boolean(pending),
  };
}

export function buildCurrentVersionNotice(
  current: RuntimeVersionInfo = resolveCurrentRuntimeVersion(),
): UpdateNoticePayload {
  const bundled = findBundledChangelog(current.version);
  return {
    version: current.version,
    build: current.build,
    releaseKey: current.releaseKey,
    date: bundled?.date,
    kind: current.kind,
    notes: bundled ? bundled.notes.slice(0, 5) : [t("whatsNew.unavailable")],
    releaseUrl: buildTagReleaseUrl(current.version),
    source: "manual",
  };
}
