# components/
> L2 | Parent: ../AGENTS.md

SettingsIconShelf.tsx: 展示六款图标。锁定项展示来源、五色色盘、分集计时或七日拼片。
IconReward.tsx: 原生时间线驱动图标回弹和纸屑。提供选用、稍后与重试。
SocialEveryInfraTab.tsx: 在社交源设置中填写密钥、测试连接和查询余额。
WeReadSendModal.tsx: 原生微信读书网页扫码登录（含验证码与过期续传）及流式三阶段传书弹窗。
BookPluginManagerModal.tsx: 中立外部书库插件（sip-book-plugin/v1 预检确认与 SHA-256 校验）与通用 OPDS 1.2 书库管理弹窗。
DiscoverExternalResults.tsx: 发现好书内已启用外部书库插件与 OPDS 1.2 的统一检索结果卡片与下载入库入口。
Icons.tsx: SipLogo 跟随图鉴选择。提供静音、上下排序、侧栏排序（`ArrowUpDown`/`ChevronsDownUp`/`GripVertical`）与导图/图解（`GitBranch`/`Code2`/`Minus`）图标。 Lucide vector icon wrappers plus official SipLogo (orange ribbon S PNG, zero sparkles icons).
AiArtifactCard.tsx: 回复分段与图表按当前可见文本计算一次。无宿主回调时按单条回答构建灯箱图库。将视频编辑请求转给当前伴读栏。AI 对话内联交互卡片（`sip-ui`/`mindmap`/`mermaid`/`infographic`/`svg`/`html`）与 `AiArtifactMessage` 统一渲染器（启用 `<Each key="index">`、`TextView options={{ streaming }}`、无左竖线 `blockquote`、拦截标准 Markdown 表格交由 `ChatMarkdownTable` 消除横向滚动、`splitThinkingAndBody` 隔离与行内 WebView 上限 ≤2 且禁用滚轮劫持）。
ChatMarkdownTable.tsx: 零横向滚动的 GFM Markdown 表格原生渲染器（窄栏 `< max(460, cols * 145)` 自动切换为纵向叠卡，宽栏按 `flex-1 min-w-0` 等比折行网格展示，无左竖线装饰）。
SipUiCard.tsx: 纯 NSH 原生「细品五器」（`digest`/`compare`/`sequence`/`recall`/`lexicon`），支持 <460pt 窄栏自适应、苏格拉底多级提示、AnchorBus 反幻觉胶囊、v1/v2 原地迭代、存笔记与加入 FSRS 生词本五态闭环。
AiArtifactModal.tsx: 展示实际保存位置。全局全屏 WKWebView AI Artifact 交互画布（离线 MindMap 缩放/拖拽/折叠/展开且默认收起末级、SVG 缩放、HTML 沙盒交互、跟随全局正文字体与主题自适应、高清 PNG/复制图片/独立 HTML 及 `~/OpenArtifacts` 导出）。
SipArt.tsx: SipBrewLogo 跟随图鉴选择。提供品牌标志、播放指示、进度转圈、`SipWorkingDot` 呼吸光点（AI 后台忙碌标签与模式胶囊）和加载骨架。空状态独立绘制。
PixelFriends.ts: 按场景保存 18 个图集区域。两组闭眼帧另存眼部坐标。
SipPixelFriend.tsx: NSH Canvas 按原比例显示图集局部。评分成功后可触发一次眨眼。
SipEmptyState.tsx: 组合像素书友、业务标题、说明、标准化直达补齐主次动作（`primaryAction`/`secondaryAction`）和自定义操作。根容器、文本区与按钮行锁定 `w-full min-w-0`（窄栏文案 `maxWidth: 260`，常规 `380`、按钮行 `420`），避免 `flex-wrap` 在 `Scroll`/窄列下横向溢出裁切。窄栏图案宽 64 pt。
ActivityCenterDialog.tsx: 下载百分比与浮窗一致。进度条显隐保留行高。双 Tab「生成产出 / 后台任务」中心弹窗（`⌘⇧A`）；「生成产出」带视频封面/图片缩略图、时长/比例/大小元数据、一键另存为 MP4/保存图片到下载目录（含就近已保存反馈与打开链接）、资料包与 Finder 定位；「后台任务」清洗原始 CLI 报错、给 WebDAV 同步报错直达设置页、每条报错支持 `×` 单条忽略，并以 `Trash2` 图标 + 自定义 `SipDialog` 二次确认仅清空后台任务记录而不影响产出与本地文件。
AiMemoryDialog.tsx: 双模式 AI 阅读记忆（`MEMORY.md`）弹窗编辑器，支持「快捷引导（点选关注话题/伴读风格/降权方向/术语偏好 + 可选结合本机阅读足迹由 AI 优化生成 + 一键撤销）」与「Markdown 源码」自由编辑双向同步。
FeatureTipBanner.tsx: 克制、可永久关闭的语境式轻提示横幅，替代阻断式新手弹窗。
FirstTouchShowcase.tsx: 有内容时在精读后显示单行入口。空刊显示四张体验卡。FirstTouchQuickBar 提供列表捷径。
SipAiCraftStage.tsx: Shared 60fps AI crafting theater (bespoke Canvas animations, 4-step live pipeline checklist, queue-state banner, task cancellation, asymptotic progress bar, and clickable rotating reading aphorisms) for Cards, Deep Read, and Guide processing.
SipButton.tsx: 延迟指示、慢请求和超时按阶段唤醒。无文字按钮收紧图标间距。加载结束才重置计时。接入 `sipButtonTransition`（连续曲率圆角+色彩/按压过渡）与 `sipPressStyle`（仅按压缩放 `0.975`，悬停零抖动），强调/危险/成功态采用柔和淡描边，完成态保持清爽原版 `Check` 图标。Shared 5-state interactive button primitive enforcing pointer cursor, hover/active press feedback, 60fps SipSpinner loading lock with 4s slow-network tabular-nums elapsed cue and 45s safety-timeout unlock, danger variant, inline confirmation state, distinct disabled/loading opacity, and optional custom SipTooltip with zero layout jitter.
ActionMotion.tsx: 按当前条目的写入回执触发收藏反馈。切换侧栏时滑入选中底色。
SipMotion.tsx: 计数变化只按新目标启动计时。深色开启时，滑块改用按钮前景色。导出原生 Animate-UI 风格动效原语：`SipSwitch`（弹簧滑轨开关，支持 `interactive={false}` 内嵌行）、`SipChevron`（弹簧旋转 0°/90° 折叠箭头）、`SipPulseIcon`（仅 `false->true` 触发单次微弹）、`SipSpinIcon`（360° 刷新旋动）、`SipCopyButton`（复制/已复制防抖动过渡）与 `SipCountingNumber`（`tabular-nums` 平滑数字滚动，尊重 `reduceMotion()`）。
SipChrome.tsx: fill 让分段控件平分可用宽度。动态提示同步为按钮的辅助功能名称。`SipSegmentedControl` 内置 `onLayout` 测量与 `SIP_SPRING_PILL` 弹簧滑动胶囊（首帧无飞入、无测量回退）；`SipIconButton` 接入 `sipButtonTransition` 与 `sipIconPressStyle`。Shared chrome primitives (`SipPageHeader` locking TOP_BAR_H: 48, `SipSegmentedControl` with fixed font-medium anti-jitter, and `SipIconButton` with uniform 28/24pt sizing and custom SipTooltip).
SipTooltip.tsx: 按系统转换组合键和旧式 Mac 符号。isMacPlatform 按运行平台选择快捷键标记。开启 `startingStyle`/`endingStyle` 轻微缩放淡入淡出过渡。Custom Sip-styled floating tooltip primitive powered by nsh/base `<Tooltip>` with optional monospaced keyboard shortcut keycap, reactive label/disabled getters, and zero hover jitter.
SipDialog.tsx: 遵循减少动态效果。重开恢复完整可见状态。autoFocus 默认聚焦首个控件。弹窗打开时卡片主体执行 `scale(0.968 -> 1)` + `translateY(8 -> 0)` 入场动效（尊重 `reduceMotion()`），关闭按钮接入 `sipIconPressStyle`。SipToastLayer 在最上层弹窗显示反馈与撤销入口。activeDialogToastSlot 连接 SipShell。统一弹窗容器。导出 SipDialog、SipDialogCloseButton、SipDialogFooter、SipDialogSize、openSipDialogCount 与 dismissTopSipDialog；内置遮罩点击关闭、Esc 分层退出、进行态关闭锁定、顶部图标关闭和底栏左辅右主动作层级。
Splitter.tsx: 单击不保存窄窗下的临时列宽。Reusable PanResponder-driven vertical column splitter supporting reactive max bounds, col-resize cursor, and double-click width reset.
SidebarHeader.tsx: 字标、搜索与命令、后退和前进。按钮与键盘共用 SipShell 路由。
Sidebar.tsx: 主栏与折叠栏复用选中反馈。更新入口按阶段切换，进度条独立刷新。书架接受拖放。单本打开，多本定位本地书架。站内收藏显示文章与单集合计。剪藏与导入汇总文件、链接和本地媒体。在临时侧栏选择完成后关闭抽屉。公开导航选中状态。覆盖列表时只关闭侧栏，不改变常规折叠偏好。提供订阅虚拟列表的滚动视口。三抽屉左栏导航壳（组1高频阅读：今日细品/全部订阅/随机漫步/探索发现；组2书房：电子书架/剪藏与导入/收藏/知识本；组3订阅区委托），移除重复「精选栏目」，底栏提供全局「编辑侧栏」图标按钮（`sidebar-edit-btn`），编辑态顶栏仅保留单处轻文字 `完成`/Esc、底栏「恢复默认」与「已显示 X / Y」，折叠态图标栏 100% 同步显隐、空分区自动消失。
SidebarEditRow.tsx: 向辅助功能提供勾选状态。侧栏原地编辑模式共用勾选行组件（保留左侧原图标，右侧 16×16 轻量圆形勾选指示器，零布局抖动与零左竖线）。
SidebarSubscriptions.tsx: 父分组共用有序子项索引。单条退订先确认。订阅行按 28 pt 估算并用主题色显示选中状态。复用侧栏视口，按订阅键渲染可见的订阅行和编辑行。拖拽仅测量挂载行。侧栏纯粹「订阅」区块（不再混入全部订阅/链接导入/本地文件与未分组本地剪藏目录），极简 2 按钮顶栏（`+` 新增菜单 / `···` 含排序与 `flat`/`kind` 按形态分组二级子菜单及统一「管理订阅与分组…」，编辑态自动隐藏），极简右键菜单（频道收敛为 7 项含 `移至分组`/`更多` 二级子菜单与 SF Symbols，分组收敛为 5 项，移除上移/下移与批量管理冗余项），支持 `sidebarHiddenKeys` 单项与分组从侧栏隐藏（不退订）、原地编辑态全量勾选与按类型快切、星标置顶、自定义分组与跨组拖拽，并在「更多」子菜单为 YouTube 订阅提供「加载更早的历史视频」「拉取全部历史视频…」。
KnowledgeHub.tsx: 「知识本」统一工作台壳，顶部单行纯文字轻胶囊 Tab 栏切换金句（`HighlightsView`）、生词本（`VocabView`）与学习统计（`StatsView`），仅开启单项时自动隐藏 Tab 栏。
StreamList.tsx: 通过状态仓库记录全部订阅的筛选与重置。剪藏空列表竖排三个等宽入口。窄栏收起导入文字，保留五项操作。列表顶部收拢计数与筛选图标至顶栏并仅保留一条顶栏底线，移除下方多余分割横线（单频道直出卡片，保留全部缩略图与英文原题对照）。单集视频和播放器共用下载窗口。文章、音视频和可选的 X 书签各显示全量计数。收藏检索只改变列表。节目与文章共用主题描边和标题层级。恢复查询时保留阅读焦点。专注阅读时保留挂载，隐藏输入框释放焦点。列表查找覆盖本地全部页面。换词和重置保留当前单集。按可用宽度呈现列表。窄窗为系统窗口按钮留出空间。`clips-hub-tabs` 收敛「剪藏与导入」为「全部 | 文章 | 音视频」三栏分段控制（顶栏固定「剪藏与导入」并收口 `+ 导入` 菜单弹窗）：`全部`（`clips-mixed-list`）按收入时间混排文档与导入音视频并复用 `renderArticleRow`/`renderEpisodeRow`，`文章` 合并全部剪藏目录并在 ≥2 目录时显示 `clips-folder-filters`（默认剪藏目录标注 `默认` 与 Globe 图标，重名/相似目录自动附带父目录名），`音视频` 合并链接平台与本地文件并显示 `clips-media-filters`。只滚动到未充分可见的条目。搜索可直接回车和清除。菜单仅标记当前列表。非当前单集通过右键菜单加入或移出待播队列（列表行不常驻待播按钮）。全频道文章流支持默认「最新」与本地个性化「推荐」排序切换、换一批重排、曝光批量上报、推荐理由微标及右键「多看这类 / 少看这类」即时反馈。排序栏仅在支持推荐或 HN 排序时无底线轻浮展示。文章/动态/收藏/X书签与音视频列表均采用原生虚拟 `<List>` 按视口渲染，滚到底部无感加载下一页（`loadOlderArticles` / `loadOlderEpisodes` / `loadOlderClips`）。 菜单由 Popup 绘制，顶栏与 HN 图标按钮统一接入自定义 `SipTooltip`。在「收藏」模式下顶部提供「站内收藏 | X 书签」分段 Tab 切换（关闭 X 书签开关时自动隐藏）。仅在聚合「全部动态」呈现轻量化发现博主 `+` 按钮；动态模式下按已订阅平台动态呈现带未读数筛选芯片、`SocialAvatar`/`PlatformIcon` 头像与矢量品牌角标、去重短博摘要、论坛/视觉/短博体裁自适应与 6 级缩略图兜底。文章与节目列表、筛选和搜索。
ArticleFlow.tsx: 文章标题区展示原文、来源与阅读估时。文末预告下一篇。已读状态和收藏由 appStore 写入。
AssistantMemorySources.tsx: 区分输入来源与写入。按编号回到消息，按版本打开记忆。
AssistantMemoryEntries.tsx: 逐行编辑唯一 Markdown 草稿。保留分区和列表前缀。
AssistantSessionsMenu.tsx: 显示摘要。搜索旧问答并定位原消息。顶栏提供新对话。按最近更新时间展示历史标题。
LearningAssistantView.tsx: 从来源定位问答。记录生图依据。按对话恢复草稿。绘图冻结选文或上一条回答。编辑与听写时暂停主动提醒。切换助理关闭弹窗后在对话流底部呈现接班问候与 2 个可点话题按钮。支持选中 AI 回复弹出引用追问 / 存笔记 / 复制浮条（`AiAnswerSelectionPill` + `attachedQuote`）。顶栏右上角提供简洁 Aa 对话排版浮层（字体风格/字号/排版松紧/对话宽度/纸面）并支持恢复默认。在最新对话按需出题。首访可直接练习。Tab 采纳建议。原文往返恢复聊天位置和作答。输入框保留独立草稿。
AssistantMemoryModal.tsx: 打开指定页。保存时核对原文。按设备保存下一句预测开关。编辑想多看和少看的主题。设置跨午夜的安静时段。保留未保存的草稿。
AssistantPersonaPicker.tsx: 首访与切换共用三张助理卡。收起时保留当前选择。用界面语言说明特长。
AssistantPersonaModal.tsx: 上传或恢复头像。切换与完成前保存名字、回复篇幅、表达倾向和性格。写入失败保留输入。关闭弹窗且最终助理变化时触发本机接班问候。
AssistantConversation.tsx: 已完成的回答可展开记忆来源。按会话编号读写卡片状态。区分短聊出处与普通回复引用。显示工具调用的实际结果摘要。在指定轮次后显示练习。将订阅和媒体地址改为站内预览。显示本轮原句、对读出处和媒体/书籍封面卡（含推荐卡封面与破图回退）。每段前后文独立展开。已完成与流式回复、提问气泡和原句引用共用独立助理排版与主题样式（消除流式结束跳变）。重试保留已读正文。推荐卡按原句续读。
AssistantResourceCards.tsx: 短聊按单栏显示标题、浅底原句与原链接复制入口。可展开并选取原句。播放起点取自本机字幕。渲染助理回复下方提及的小宇宙/YouTube/B站/TED/播客/电子书紧凑封面卡（1:1/16:9/2:3 固定宽高防抖），支持本机音频播客一键悬浮播放、双列自适应布局与只读外部元数据异步补全。
AssistantRelatedPassage.tsx: 同一篇内容共用一次反馈写入。按内容编号同步少推，按原句确认喜欢。反馈成功后查询续读原句。会话保留一个续读入口。清除时忽略迟到回执。原句链接和对读按钮独立。卡片问题换行，给对读操作保留宽度。将原卡和续读出处按阅读顺序送入对话。
AssistantOnboarding.tsx: 预览三位助理。各自保留名字草稿。可选本地头像。开始阅读时保存选择。
AssistantExcerpt.tsx: 收起长引文时提供定位回调。练习题卡和对话气泡共用长摘录开关。只控制可见行数，保留原文用于定位和作答。
assistantStudySession.ts: 识别选读和对照请求。按建议卡保留作答与追问草稿。
AssistantStudyCard.tsx: 沿用会话的答题编号。题卡与追问分开听写。保存文章偏好后在原建议底部提供续读原句和对读问题。只显示当前可作答的问题。原题和理解追问各自保留作答。逐字命中后可换场景或补充理解。重答不改期。复习安排和原文操作分组换行。原句、译文和笔记一起展开。提供会话内的练习状态和题卡。看出处后恢复核对，重抽时清空作答。每轮独立保存作答和译文展开状态。将导读问题和原句出处交给助理页。回忆题追问带本次作答。
ArticleReader.tsx: 按来源读取划线。专注与换栏共用过渡。只把当前问题的读图方案交给生图任务。按文章编号隔离听写。在正文中定位并短时标出原句。迟到的定位不跨文章。伴读保存冻结文章和消息。追加笔记按文章排队，迟到回执不改当前草稿。问答选区浮条复用 `createAiAnswerSelectionState` 防止点击失焦误销毁。伴读栏底色采用极淡 `bg-sip-companion`（对齐音视频、电子书伴读栏）并采用方案 A 纯文字轻胶囊标签与齐平右侧工具栏；网页剪藏与本地 Markdown 外文文章通过 `format="markdown"` 接入双语对照。卡片与笔记按文章偏好显隐。隐藏时仍可临时查看指定笔记。划线批注与手录摘录支持多行 Markdown 编辑与 `MarkdownNoteView` 富排版渲染。文章导出跟随中文和英文字体。原文与外链按主题重新配色，保留解析结果。导出 A4 后可查看任务和原文。补抓 X 外链后保留最新收藏标记。仅保留当前版本的文档。无划线时跳过文本索引。宽窗标题可回顶。ReadingProgress 提供回顶与返回原处。向栏目历史提供滚动偏移。正文宽度变化时保留阅读位置和文末状态。专注阅读可由顶栏或 F 键切换。按正文实际宽度调整页边距和语言工具栏。伴读栏只使用正文以外的空间。长文逐批显示并缓存译文。重试只补缺段。切回原文后停止排队。按文章 ID 区分问答忙碌状态。保存划线和导出 PDF 时阻止重复提交。视频使用文章原文和来源。等信息流加载完再显示选文提示。顶栏与伴读栏图标按钮统一接入自定义 `SipTooltip`；动态头卡自动隐藏 `uid:...`/UUID 等内部技术 ID 并去除重复平台小徽标。显示 RSS、本地 Markdown 与全平台社交动态（Hacker News 条目路由至 `HnReaderPane` 原文×速读×评论双核阅读，其余平台保持短博 / 论坛标题优先 / 小红书视觉图集置顶三体裁自适应、`SocialAvatar` 头卡、微博截断长文与引用按需「展开完整微博」/「展开完整引用」及登录重拉闭环、非中文按行 AI 语境自动双语对照与 `双语 | 中文 | 原文` + 强制重译/`T` 快捷键 + 失败/空返回行内重试与 AI 设置恢复横幅、`BilingualArticleBody` 4 套排印样式、`SocialVideoPlayer` 内嵌视频、多图灯箱、外链卡+`抓全文阅读`、无左竖线完整包边自动折叠引用卡及完整 Aa/TTS/划线/AI 能力）。右键菜单和浮条共享工具设置。选文记录原文链接、版本与位置。漫步返回按钮内嵌顶栏，右侧伴读栏最小宽 310pt 并保护右内边距。
HnReaderPane.tsx: 评论按卡片底色校验字色。Hacker News 精简双核精读组件（顶栏零冗余灰框，标题直跳 HN 原讨论、标题下紧凑展示 Lucide 点赞与评论计数），默认自动抓取「原文正文」（YouTube 链接直连免 Cookie 字幕抓取并支持独立 AI 字幕总结卡与跳转视频页观看；保留双语/Aa/划线/查词），平级切换「讨论速读」（导语/要点/分歧/可定位评论观点/本机 AI 结合视频字幕与评论总结）与「评论区」（进入双语/中文模式自动批量翻译评论、最佳/全部筛选、收金句与做海报）。
MarkdownNoteView.tsx: 共享多行 Markdown 批注渲染器（`preserveLineBreaks: true`、`normalizeNoteMarkdown`、`borderLeftWidth: 0` 柔底引用块、宽松列表与段落间距，可选 `selectable`），供书摘/文章/电子书/金句页复用。
SelectionTools.tsx: SelectionBar 渲染常用工具（含记忆色一键划线 Split Button、命中已有划线时切换为取消划线与原地 5 色改色、带想法删除原地二次确认、记笔记预填原想法更新、保存中同步禁用与选区防错关、英文长句自动浮现的「析句」）、更多菜单、行内颜色板和多行 Markdown 笔记输入框。SelectionSettings 编辑位置。SelectionTranslation 使用 SipDialog 呈现分段引擎/语种切换（默认引擎自动跟随「双语对照与划词翻译」场景配置）、所在段落语境消歧、译文复制与收藏。
HighlightManageControls.tsx: 共享 5 色原地改色点条（HighlightColorDotPicker）、有想法原地轻量删除确认条（HighlightDeleteConfirmStrip / HighlightDeleteAction）与电子书单击原地浮条（BookHighlightPopover，含微信读书只读保护与多行 Markdown 想法编辑）。
SentenceAnalysisDialog.tsx: 全局挂载于 SipShell 的长难句语法剖析弹窗，提供「只看主干」与「意群断句 /」即时切换、核心主干与结构抓手卡、倒装/省略/插入等阅读难点与语序还原、意群结构拆解及一键收进金句笔记。
WordCard.tsx: 使用 SipDialog。限定候选词范围。保留完整原句。词典发音与原声共用一个播放器槽。原声支持循环。PronounceButton 支持词光英美/例句真人音频、macOS TTS 兜底与加载态反馈，切换时停止。fetchWordAtlasCached 提供会话级词光缓存。LookupSentence 把例句中的英文词映射到原文位置，支持自定义字号、行高、字重、颜色、对齐、阴影与选区开关，供字幕、视频叠加字幕与随机漫步共用。接收选词与出处，查询 SubCast 词典并异步水合词光插画、搭配、例句与辨析提示，支持一键「已认识」（不再标为难词）与按需「AI 语境记忆技巧（词根/辨析/CEFR）」。确认后保存到同一生词本。书籍可直接发送到 Anki。
ShelfFields.tsx: 复用书源切换和查找。输入框按窗口宽度在顶栏与第二行切换（已移除冗余顶栏云同步图标 `ShelfSync`）。
shelfSession.ts: 按书籍下标初始化视口。换列后校正行内偏移。成功导入后清空本地筛选并定位。按书源保存检索、首行与选中书。按书籍对象缓存检索文本，网格和列表按首行对齐。
BookshelfView.tsx: 同步设置使用固定高度弹窗。内容区独立滚动。逐批导入拖放的文件。成功后定位首本。接入窗口内查找和分层退出。顶栏以书源标签区分双书架、本地导入与拖放（云同步与挑书入口保留在「导入书籍」下拉菜单中）。书架内的发现页保留原书架，支持返回和 Esc。`BookSourceManagerModal` 改为在 `SipShell` 全局单次挂载。
LocalShelfPanel.tsx: 从上次首行挂载清单。键盘查找、格式与状态联动。列表和网格共用书籍定位。本地续读卡片（按宽度显示 1–3 本、含全部在读入口与无嵌套点击热区）、列表新书标记与筛选。空状态通过宿主打开书架内的发现页。在虚拟网格和列表间切换。
ShelfJacket.tsx: 缺图书籍按标识选择版画，按标题长度排印。Canvas 随可见书格挂载。
ShelfGrid.tsx: 按书籍下标定位首帧。按窗口改变列数并恢复首行。缺图时挂载 ShelfJacket。NSH List 按列复用书格。ShelfCover 解析封面、可选右上角新书徽章和缺图版式。
shelfLayout.ts: 从可用宽度计算列数、书格高度、分栏边界、续读卡片数（1–3）与 7 天自动过期的新书徽章判定。
ShelfNotes.tsx: 从 bookStore 获取书摘偏好键。按选中书籍读取个人划线与章节热门榜。保存宽度和书摘排版。
ShelfQuote.tsx: 漫步页按独立版式显示出处和划线人数。区分原文和想法，想法使用 `MarkdownNoteView` 渲染。提供原文复制、带出处复制、海报与收藏。
WeReadDetails.tsx: 点击封面后获取简介、出版资料和全书热门划线数。个人划线数来自书架快照。优先用阅读器链接打开书籍。
Popup.tsx: 允许指定对齐边缘并维护 openPopupCount / closeTopPopup 栈状态供全局快捷键与 Esc 分层收起复用；入场接入 `sipEnterMotion`（按 `above` 方向轻位移淡入）；同时导出 `SipPopoverCard` 提供统一毛玻璃浮层容器（`macos={SIP_BACKDROP.popover}`、`borderCurve: "continuous"`）。通过原生锚点把菜单放在滚动区域外。拦截底层点击。点空白或按 Esc 收起。
ReadingType.tsx: 使用 Popup 与 FontChipStrip/EnglishFontChipStrip/EnglishSizeOffsetControl。书摘和文章共用的 Aa 面板（含明暗与五套界面主题快捷切换、内置/本机中英字体搭配与英文字号偏移、双语排印顺序与 4 套译文样式预设）。由调用方传入各自的排版偏好。
FontPicker.tsx: FontChipStrip 提供「管理字体」与本机选择入口。快捷选择忽略过期下载结果。保留英文字体、字号偏移以及弹窗的导出。
SystemFontModal.tsx: 在 SipShell 挂载唯一字体窗口。根据常用项、导入副本和当前选择列出已添加项。扫描结果只用于本机筛选和标记缺失。
OpenFontGallery.tsx: 先显示 43 款离线字样，支持 7 大分类筛选（全部 / 明朝宋体 / 楷体书法 / 现代黑体 / 圆体展示 / 英文衬线 / 英文无衬线 / 代码等宽）、实时关键词搜索、授权与风格说明、按需下载预览（OTF/TTF 及受限单条目 ZIP）并写入书库切换；底部附「更多官方免费字体（下载后导入）」导航卡与一键导入按钮。
WeReadShelfPanel.tsx: 按书源独立检索并恢复书摘。微信读书筛选、同步与逐书菜单。封面打开详情，书名打开书摘。
BookReaderWorkspace.tsx: 按编号核对撤销记录。按书取划线。切换 PDF 圈选、手写、文字与擦除工具。按书保存批注。保存封面成功后更新缓存。快捷键记忆上次划线颜色。原地管理既有划线。分别标注本地有声书、同步播放和朗读。页脚目录和顶栏搜索直达伴读栏。窄窗工具换行。分页 PDF 按画布宽度重排。双击和生词点击沿用选文偏好。选区快捷键只指定本次动作。从书架进入时原路返回。按进度偏好显示或淡出底栏文字。流式书按宽度保留章名和百分比。固定版式只显示页码。按书籍与请求 ID 返回视频专用章节文本。仅在前台激活态累计阅读秒数，切书、失活与退出时强制落盘未满防抖周期的页码/CFI 与末尾秒数后再调度 WebDAV 同步。支持双击英文单词与点击书页生词细虚线原地弹出 `BookSelectionPopover`（离线词典秒查、一键收生词、原地翻译与一键存为双语划线）、选区单键快捷键（`T/D/S/H/A/N`）、PDF 跨行连字符断词清洗及 EPUB/TXT 整章内联双语对照（顶栏 `双语` 开关与 `T` 快捷键）。在画布就绪后加载目标位置。将书页选区换算成窗口坐标。向共用浮条提供章节、定位和朗读。
BookSelectionPopover.tsx: 保存明确切换的标签与引擎。按选文和引擎复用请求。查词只访问本地词典。过期结果和翻译错误不写入收藏。电子书阅读器锚定式原地轻量浮卡（查词 / 翻译双模式切换，零全屏弹窗打断阅读心流，支持离线词典秒查、一键收藏单词、深度词卡展开；翻译模式下选英文单词/短词组自动切换为「收藏生词」，长句/段落则「存为双语划线」）。
BookReadAlongBar.tsx: 从本地选择音频文件并关联当前书籍。Modular Read-Along synchronization bar supporting native EPUB3 Media Overlays (SMIL word/sentence highlight, prev/next, speed) and local audiobook attachment with SRT/VTT/LRC cue preview and proportional page sync.
BookMetaScraperModal.tsx: 使用统一 SipDialog。Multi-source metadata enrichment modal querying Douban, Google Books, and Open Library concurrently to apply high-res covers, author, publisher, ISBN, description, and tags.
BookReaderInspector.tsx: 按书取本地划线。编辑本书术语，切换问答风格与多书对照。按书籍与会话编号隔离听写。在会话栏回到问题或底部。首次提问前确定会话编号。保存首答后保留手动翻阅的位置。目录分组保留层级。仅回传带链接的章节。PDF 自动页码跟随界面语言。逐条保存冻结原书和回跳位置。会话切换后保留当前选择。问答选区浮条复用 `createAiAnswerSelectionState` 并补齐「存笔记」动作。伴读栏统一对齐 `bg-sip-companion` 底色、纯文字轻胶囊标签与无多余横线会话栏。区分尚未搜索与搜索无结果。视频优先使用选文、已附 PDF 或当前章。Resizable 4-tab book reading companion (AI 伴读 with full Markdown TextView rendering + live streaming caret + 20 custom quick prompts + `/` slash menu + per-book chats/drafts & save-as-note | 目录·书签·全书搜索 | 本书笔记 with multiline Markdown editor + adaptive height + `MarkdownNoteView` + Obsidian MD 导出 | 读书知识卡片).
WalkView.tsx: 页签保留固定点击区域与字重。收藏词、例句以及文章/播客的英文标题与摘要均支持英文单词直点查词与加生词本，全部中英文段落支持划词弹出 SelectionBar（翻译/查词/析句/收金句/复制）。查词保留自测状态。单条漫步、分类、双向历史游标与原文查词；底栏区分「下一条」与「换一条」并提示 `← → / J K / 空格 切换`。WalkTab 统一选项尺寸。WalkReturn 内嵌阅读器顶栏。英文标题和摘要支持原文、中文和对照。
ForYouView.tsx: 详情载入后记录打开事件。保存偏好后只更新原批次。今日细品与更多推荐。原位阅读打开后才计入进度。保持简报位置和模式。
BriefingSpread.tsx: 精读按可用宽度选择单列或双列。先显示标题，封面加载时保留导读。
DailyBriefingPanel.tsx: 将速览偏好交给简报会话。在刊头提供模型设置与缺译补全入口。期次切换、分组计数、音视频早报和热点。精读与速览共用简报会话。
BriefingVideoDefaults.tsx: 保存日报默认风格和自动预制设置。音色与片尾的输入草稿交给制片页。
BriefingVideoSetupDialog.tsx: 新建整期与单篇。切换文章或关闭时清除本次风格。设置区滚动，保留确认按钮。高级设置修改日报默认。显示首镜与进度。
BriefingVideoStyles.tsx: BRIEFING_CHOICES 供新建与重绘共用。briefingPreset 区分日报预设与自由定制。放映室可编辑提示，确认后才提交。
BriefingVideoStudioDialog.tsx: 日报放映室播放成片与定位原文。按当前版本换画幅、重做单镜或重绘。切换作品或页签时丢弃草稿。仅提交时的重绘面板响应回执。导出视频、封面和发布资料。
BriefingPictorialDialog.tsx: 零等待实时声画早报弹窗（SipDialog 840px），从悬浮播控条唤起，随早报 TTS 同步展示 L1 高清图/排版舞台、来源标、霞鹜文楷标题与柔底口播词，支持一键跳原文及导出高清视频。
GlobalMiniPlayer.tsx: 统一可拖拽悬浮精听卡（方案 D 双层结构，376×128，收起为 54×54 圆形封面进度环球），同时支持全局音频播客（方形封面、节目副题、ArrowUpRight 回详情、Minus 收起、全宽进度条与对称时间、倍速胶囊、快退15s/实心主播放键/快进30s、字幕直达、加载态、主动关闭销毁）与今日早报口播（保留全部原有 testID 与交互）。
BriefingMiniPlayer.tsx: 兼容导出层，转发至 GlobalMiniPlayer。
AmbientRecallCards.tsx: 返回按钮隐藏长篇名。主动记忆闪电（`AmbientRecallEndSection` 文末主展示区 + `AmbientRecallSection` 右侧栏卡片 + `ReaderReturnButton` 跨篇/跨模态返回胶囊），整卡可点（忽略与底部操作保持兄弟节点零嵌套）、打开中加载态、AI 一句话连接点（柔和圆角底色无左竖线）、手动重新挖掘与永久忽略。
BriefingQuickSection.tsx: 卡片和目录共用多看、减少推荐操作。写入期间锁定同一条反馈。按来源组合速览卡片与目录。只看未读时提供返回全部。
hackerBooks.ts: 书架和命令面板共享书目、质量排序与书名作者索引。搜索可命中无评分图书。
BookSearchState.tsx: 每个在线书源独立记录检索版本。按等待、空结果、失败显示下一步。
DiscoverBooksPanel.tsx: 默认搜索精选书单和公版书库。乔木书库与自定义网络书源均由 Labs 实验开关控制。
CalibreKindleModals.tsx: 用 metadata.db 说明 Calibre 根目录。导入和推送统一使用 SipDialog。Global desktop power-tool modals for native Rust Calibre `metadata.db` import and Kindle/KOReader wireless delivery + bidirectional progress & annotation sync (SSH `.sdr`, USB, and `My Clippings.txt`).
SettingsBooksPanel.tsx: 书库位置显示跨平台路径提示。Standalone Settings › 书库与同步 panel with segmented sub-tabs (本地书库与云同步 / 微信读书), WebDAV cloud sync, WatchFolders auto-ingestion, copy/link storage mode, custom library folder, starter books restore, custom fonts, Calibre, and Kindle/KOReader sync.
TranscriptionControls.tsx: 首次和重新识别共用引擎与语言选择。按任务阶段提供暂停、继续和停止。
MediaTranscriptBody.tsx: 「⋯」菜单与空状态可导入 SRT/VTT/LRC/JSON 字幕文件，旧字幕可恢复。按节目取划线。工具条去底线轻浮，未翻译提示收进圆角小卡，底部「回到当前句」为单层浅色玻璃胶囊。区分转写和翻译失败。长节目按小时显示时间。整句与选段共用浮条。保存校准前后的时间。原生列表按可见区加载。右侧字幕文稿跟随全局正文字号（`fontSize - 2`，12–24px），不随视频画面字幕字号联动。字幕高亮保持固定行高/边距/边框几何尺寸零抖动，播放跟随去重并平滑滚动。字幕时间码跳转，正文点词或选段。手动翻阅暂停跟随。顶栏精简为「搜索 / 章节 / 跟读 / 条件补译 / ⋯ 更多」，并将句数元信息、复制全部、导出、来源音轨、时间校准、重转与恢复收纳至自定义 `Popup` 下拉菜单避免窄栏截断。接入首次识别与重新识别，已有字幕保留到任务成功。挂载 `ShadowingBar`（云端+本机跟读打分/定时停顿）及直播/首映未开播专用提示卡（`isUpcomingOrLiveError`）。
ShadowingBar.tsx: 行内跟读教练条，自动探测本地或云端（DeepSeek/豆包/OpenAI）ASR，提供 120ms 实时声纹音量条、停顿自动识别逐词亮绿评分与智能/定时停顿倒计时。
SubtitleStyleEditor.tsx: 播放器浮层与设置页共用的双语视频字幕实时预览舞台，提供 3 套观影场景预设、中/原文 6 色独立配色、黑底胶囊/描边无底切换、语序与仅作用于画面/随听区域的「画面字幕字号」（12–32px）调节。
ReadingTabSettings.tsx: 文章与音视频分组显示独立开关。音视频组件供设置页和播放器复用。
MediaReadingHeader.tsx: 展示所有已启用的标签，支持 `busyTabs` 在后台转写/翻译/精读/导读/问答时呈现 `SipWorkingDot` 呼吸光点。宽度不足时切换文字与图标，工具分行。
MediaReadingScroll.tsx: 记录视口上部的相对位置。精读、导读、问答重排时恢复位置。精读和导读完成生成后显示阅读进度。
MediaFocusBar.tsx: 专注时复用播放、定位和倍速。画面在正文右侧留白中展开。
MediaCompanionPanel.tsx: 按单集编号隔离听写。伴读保存回执绑定单集和消息。逐条保存失败项仍保持勾选。精读和导读复用 MediaReadingScroll，问答改用独立 Scroll 接入方案 A「提问顶置 + 屏外静默生成 + 悬浮回底胶囊」。问答选区浮条复用 `createAiAnswerSelectionState` 防止点击失焦误销毁。接收可见标签。换位和专注期间保留问答草稿。按媒体类型切换字幕开关。字幕页 `Aa` 浮层拆分为同步全局的「正文字号」（影响右侧字幕列表）与独立的「画面字幕字号 / 随听字幕字号」（12–32px）。导出沿用阅读或问答字体。讲义和问答的 A4 导出记录来源单集。提供可测量的字幕栏边界。视频优先采用整期字幕。选文标明精读、导读或问答。精读、导读和回答中的时间先查字幕，再换算到播放时间（支持 `T` 快捷键显隐正文时间戳）。 精读生成完成后可进入 DeepReader。 SubCast-style .ep-right companion panel with 5 clean underline tabs (字幕 / 精读 / 卡片 / 导读 / 问答), per-tab context-aware Aa typography popover, 2px top reading progress bars, native A4 PDF export buttons (精读/导读/问答), inline proximity stage progress bars, clickable AI ConnectCard, and magazine-grade Chinese typography.
MediaCardDeckPanel.tsx: Unified full-width Joka-style multi-ratio (`3:4`/`4:5`/`1:1`/`16:9`/`9:16`) multi-slide workspace for both Media Episodes and RSS Articles honoring `cardsProvider`/`defaultProvider` scenario routing, configurable target card count (`不限` or `3–20` per-deck override with cache isolation), configurable footer brand (`auto`/`custom`/`hidden`), W3C CLReq CJK-Latin typography, clean model-free header, live CLI queue/progress & cancellation, anti-fallback session LRU memory cache, keyboard ←/→ paging, full-screen Lightbox dialog, 4 bundled CJK fonts, and batch PNG export with Finder reveal.
AudioSubtitles.tsx: 双栏播客播放器下方贴近顶部呈现当前句，并支持 `audioSubtitlesShowNext` 开关控制是否预读下一句。点击重听或跳句，拖动进度时预览。
MediaWorkspace.tsx: 节目专注与换栏共用阅读器过渡。换位时反转分隔线的拖拽方向。专注和全屏复用同一播放器。双栏音频下方显示随听字幕。按单集编号防止重复收藏，公开书签选中状态。播放器和字幕栏共享最小宽度。右括号键切换字幕栏。分别显示音频与原生视频错误。优先播放已下载音频；等待 `episodeLoading()` 结束后再按规范 ID 自动拉取共享或官方字幕，避免乐观 stub 竞态。将进度交给 listeningSession。按校准时间定位。字幕变化时构建当前句索引。原生画面单击播放，双击全屏。切换原声和精读时停止另一方。默认优先使用基于 `BookAssetServer` `localhost /yt-embed` 的无边框 `YT.Player` 官方播放器（含 6 秒预热、20 秒起播/缓冲看门狗与 `yt-shield` 点击/双击/快捷键桥接），受限或代理场景自动无缝切换原生视频流三级容灾（`native-hls` → `proxy-hls` → `mp4`，含 14 秒起播超时、2 秒轮询播中卡顿自愈与过期前 15 分钟续期）。视频画面内叠加双语字幕（`InVideoSubtitleOverlay`）仿 SubCast 支持英文单词直点查词与加生词本、打开词卡时自动冻结当前字幕句并暂停播放、关闭后 300ms 防抖续播，外层 `box-none` 保持画面空白处单击播放/双击全屏。SubCast-authentic video/podcast stage with 3-state play/loading/pause SipSpinner machine, zero-jitter fixed-height audio card, bilingual titles, clickable in-video overlaid bilingual subtitles, zero-reload native fullscreen cinema mode, draggable Splitter, and MediaCompanionPanel.
HighlightActions.tsx: 知识本单条操作。整篇笔记只提供复制、出处和删除。
HighlightsView.tsx: 播客金句时间戳支持点击在当前页通过 GlobalMiniPlayer 原地播放。按卡片宽度交给操作栏显示。打开原文后交给阅读器定位所选划线。使用统一跳转打开节目并保留历史。支持从 Cmd+K 精准定位任意深层金句并置顶高亮（`pendingHighlightFocus`）；按当前字幕校准回到节目，书摘按保存位置返回原书。单行整合工具栏+导出 Popup+40 条分页展开，统一语义色卡，笔记支持多行录入与 `MarkdownNoteView` 渲染。Unified Knowledge Studio notebook for RSS, Obsidian, WeRead, Book, and SubCast media highlights with Markdown export, and Poster Studio.
JokaCanvas.tsx: 按需启动本机海报页面。按请求编号接收 PNG 并透传离线字体回退霞鹜文楷标识（`fallbackFont`）。失败允许重试。
JokaThemes.ts: 构建脚本生成的 48 款模板目录和实际样张。
PosterModal.tsx: 四组样张共用 JokaCanvas，断网未缓存可选字体时就近提示已暂用霞鹜文楷出图。可选字体、比例和标志。复制图片与保存分开。自动保存默认关闭。
VocabView.tsx: 区分网页、阅读与媒体例句。接收助理指定的词条。三段式生词学习工作台（闪卡复习 / 拼写练习 / 全部生词图鉴列表）；批量水合词光右侧缩略插画与英美发音、状态筛选胶囊、点击任意生词行弹出 VocabDetailDialog 学习卡、Anki/CSV 导出 Popup；最后一张评分成功后通知书友眨眼。
VocabDetailDialog.tsx: 沉浸式单词详情学习卡（SipDialog 540px），展示 124px 高清词光插画、掌握度徽标、英美真人发音、中英文双语释义、常用搭配、词族、辨析提示、收藏原句与词光双轨例句朗读，支持上一词/下一词连翻与一键跳转拼写练习。
VocabSpellingStage.tsx: 吸收 SubCast 拼写节奏并融合词光多模态的拼写练习台，采用合一式字母方框直输（透明原生 Input 覆盖方框区、诚实聚焦态边框、点完发音/提示/音效/换词自动回焦），提供插画与中文提示、语境挖空句、逐字母实时反馈格、提示字母/看答案、词光按键与连胜音效开关、以及按拼写表现自动推荐的 FSRS 四档评分闭环。
CommandList.tsx: 常用命令先行。用户输入命令关键词时索引完整订阅和书架。定高行按视口渲染。底栏显示真实回车动作。
commandCatalog.ts: 收藏命令与侧栏共用 openSavedHub。分开构造内建命令与资料库命令。翻译标签与分组。按剪贴板返回值区分复制状态。仅显示当前工作区可执行的专注与伴读命令。从 CommandModal 拆出的静态命令（含订阅整理台）、外观主题及已订阅频道快速跳转目录构建器（`buildCommandCatalog`）。
CommandSearchCards.tsx: 单条命中占满行宽。标题与摘要标出匹配词。翻译操作和类型标签。选中项跟随滚动。订阅和预览复用来源标识。从 `CommandSearchCanvas` 拆出的纯卡片网格渲染器（链接直达、站内知识命中、播客/视频、社交博主含精选/认证/搬运微标、乔木精选、RSS 与 Hacker Books），支持零布局抖动的 `selectedKey` 键盘选中高亮环。
CommandSearchCanvas.tsx: 选中按钮后保持相邻位置。按用户语言列出账号检索费用。本地模式仅呈现库内命中。分类和重试跟随界面语言。分类和平台随关键词保留。卡片和键盘共用可见行。分区失败保留成功卡片。只重试失败来源。形态 2 宽屏 Cmd+K 的探索发现式搜索画布，提供吸顶范围胶囊（全部 / 博主账号 / 播客与视频 / 站内已有 / RSS 与精选 / 图书）、博主二级平台筛选（X / 微博 / 即刻 / Bluesky）、人物意图优先排序、两级渐进展开（总览 `4–6 → 10`，单分类 `10 → 20 → 搜索更多结果`）与扁平有序键盘导航投影（`CommandNavItem`）。
CommandModal.tsx: 首次启动保留初始状态。命中前 24 个目录项后停止匹配。固定输入位置。按键返回预览前的输入焦点。未选择命令时回车浏览命令。首次全局查词时加载推荐书目。本地模式下网址按普通词查找。使用 SipShell 的分栏操作。区分手动刷新与自动查询。按内容实测高度设置上下限。本地库先行。在线检索延后至输入停顿。空查询按下方向键从第一项开始。输入立即作废旧结果。同词并发请求只提交一次。形态 2 宽屏 Spotlight 搜索浮层与命令面板（按需挂载 + `animation="none"` 瞬时唤起 + 紧凑态固定 `620×520` 消除首帧下拉闪动与 `NSVisualEffectView` 闪烁；空输入/> 为紧凑命令面板；输入关键词自动展开为 920×680 探索发现式搜索画布，采用四路独立流式返回与按需深搜追加结果，支持 `↑`/`↓`/`Enter` 全键盘流式锚定选择并直达深层金句定位，未按方向键回车原地搜索不误跳，点击预览在浮层内切入 `PreviewDrawer` 并支持返回搜索结果，订阅原地生效不关窗）。
PreviewDrawer.tsx: Full-height editorial preview canvas for SubCast Media shows (with playable episodes and auto-bilingual titles before subscribing), Social feeds (incl. Readwise X accounts, Mastodon/Substack/GitHub/HN/V2EX/Reddit, with native login & open-in-browser error recovery), Qiaomu curated columns (with subscribe/unsubscribe toggle and open stream), and RSS/Blog/WeChat feeds; supports embedded mode inside `CommandModal`.
DiscoverPrimitives.tsx: 清空筛选后保留输入焦点。探索发现统一书店策展设计原语（`DiscoverSectionHeader` / `DiscoverFilterInput` / `DiscoverMonogram` / `DiscoverSourceCard` 含最多两行简介排版 / `DiscoverNoticeBar` / `cleanTemplateDescription` / `formatCleanHost` / `chunkRows`），负责消除重复模板文案、提供首字/图标视觉锚点、统一零抖动 `SipButton` 与紧凑筛选栏。
PinterestSearch.tsx: 原生瀑布流与双栏卡片展示图片、作者和画板，支持分页、灯箱、预览与一键关注。不再内嵌搜索网页。
PinterestGallery.tsx: 精选图库按主题或订阅预览公开图片。切换来源后丢弃迟到结果。
PinterestBoards.tsx: 登录自动读取关注作者与公开画板（双栏跨页勾选），逐项加入动态订阅，重试只保留失败项。
PinterestAccount.tsx: 登录后启用画板导入。退出时清空候选。设置可直达图库。范围菜单复用本机会话状态。设置和图库共用原生窗口。只检测本地会话。个人推荐在站内浏览。
DiscoverSocialTab.tsx: Pinterest 标签回传主题和画板，供搜索返回时恢复。账号与榜单独立重试。探索发现「社交动态」独立 Tab，整合紧凑单行搜索栏、多平台筛选胶囊、X/即刻/微博/知乎/HN 语境式登录与导入提示条及 Readwise 热藏榜。
DiscoverManageTab.tsx: 统一筛选本地文件夹、订阅源和节目。退订先确认。探索发现「已订阅」独立 Tab，提供模态筛选、实时检索、分组圆角清单、干净域名显示与克制退订操作。
DiscoverScopeBar.tsx: 注册 Pinterest 与 pin: 前缀。该范围内的 @用户名走作者搜索。搜索框左侧前置范围下拉选择器（`Popup` + `SipPopoverCard`），按「已连接 / 免登录公开」两列分组展示平台范围、快捷前缀提示与「管理平台连接与登录」入口，纯限定搜索范围且零换行抖动。
DiscoverStarterPacks.tsx: 订阅包按卡片区宽度切换一列和两列。发现页首屏「单行一键导入关注提示条」（`ConnectedPlatformsStrip`，仅展示可导入关注的已连接平台且永不换行溢出）与「主题订阅包」（`DiscoverStarterPacks`）批量订阅卡片。
DiscoverContentResults.tsx: 切换平台账号和内容。显示可阅读或可关注的结果。失败提示由 DiscoverView 提供。
DiscoverTedOverview.tsx: 精选页首次显示才读取 TED。失败后保留手动重试。切换栏目保留结果。
DiscoverHeader.tsx: 提供 Pinterest 图库入口与搜索范围选择。栏目入口统一为纯文字轻胶囊。固定栏目和跨平台搜索。输入法确认后提交。链接预览与订阅分开。
DiscoverDirectory.tsx: 独立请求媒体、博客精选与公开目录。反馈区分失败、筛空与空目录。
DiscoverView.tsx: 选项卡共用分类计数。卡片按订阅地址查找首个匹配。Pinterest 搜图独立于跨平台搜索。清空后回到原主题或画板。从精读恢复搜索词、范围、结果和滚动位置。换词或离开后忽略旧笔记。博客目录显示博客与通讯的收录总数。按节目语言和分类标签筛选。独立博客筛选与全量浏览按匹配偏移翻页。翻页失败保留已加载行。按栏目和检索保存滚动位置。按入口初始化栏目、查询和预览。持有本页 TED 请求状态。搜索按范围失效。失败时保留原词并提供重试。从指南直达博客、音视频或图书。书店式探索发现工作台，收紧公共顶栏（标题旁轻量返回精选胶囊 + 统一搜索栏内置前置范围下拉 + 8 个分段 Tab）、统一 2 列策展来源卡与 4 列无边框音视频封面墙，补齐独立博客实时检索与分页展开，按来源展示上下文返回标签并还原原标签页状态。
AdaptiveMediaGrid.tsx: 单图、长图和多图共用加载与重试。失败时保持原来的布局。自适应自然比例图片画廊组件（`onLayout` 测量容器宽并赋予显式像素高度避免 NSH flex 塌陷，自动代理兜底、按 `onLoad` 真实宽高比动态适配单图完整展示、长图标签、2/3/4/9 宫格排版、轻量比例缓存与零打扰原生右键复制/下载菜单），供 `ArticleReader` 与 `SocialStreamView` 共用。
BrandIcon.tsx: 集中化 AI 厂商/本机 Agent/模型家族彩色品牌图标组件（31 枚 3x 透明 PNG 源自 yetone/magpie MIT & @lobehub/icons MIT，支持按模型 ID 自动推断厂商图标 `inferBrandId`）、Magpie 同款 4 格递增推理强度柱状图 `EffortBars` 及通用推理档解析 `resolveProviderEfforts`（保障 Codex CLI 等原生支持推理档的模型始终可配置）。
KubaiIcon.tsx: 完整执行 `kubai087/kubai-icons`（MIT）Duotone `def.moves`/`def.ms` 原始编排（关键帧数组、标量目标、`rest` 初始态、`a0`/`c0` 动态层、`window` 遮罩与 `w` 描边生长），按一次性/保持姿态分类播放；三态双色层次（`resolveKubaiTones`）在素纸纯墨与 4 套彩色主题的浅/深模式下保持通透的主辅层分离，尊重系统减少动态效果偏好且零布局抖动，统一用于左栏全部导航、工具栏、编辑态与订阅文件夹图标。
MagpieModelPicker.tsx: 吸收 yetone/magpie 设计的通用双栏模型选择器（顶部搜索与自定义模型 ID 直选、左侧 40px 全部/收藏/厂商图标纵栏 Rail、右侧按厂商分组列表、FREE 徽章与收藏星标持久化）及同行紧凑推理档下拉胶囊 `MagpieEffortPicker`（支持 `above` / `compact`）。
QuickPromptsPopover.tsx: 对话输入框闪电图标（`Zap`）快捷指令弹层，支持分类筛选、关键词搜索、一键发送/填入编辑、弹层内快速新建及跳转设置页完整管理。
SettingsQuickPrompts.tsx: 后台设置 › AI 模型与路由「快捷指令」子标签完整 CRUD 管理页（12 条精选内置高价值阅读/思辨/转化/生图 Prompt、搜索、分类筛选、新增、编辑、排序、内联二次确认删除与一键恢复默认）。
ChatModelPicker.tsx: 窄栏只显示模型图标。悬停可见全名。基于 `MagpieModelPickerPanel` 与 `BrandIcon` 的对话模型/本机 Agent 双栏切换器（带彩色品牌图标胶囊、左侧图标纵栏、收藏与实时搜索），嵌入文章、音视频与电子书问答框。
AiChatEmptyIntro.tsx: 跨文章/音视频/电子书三端共享的问答空状态（严格 4 颗精选药丸：核心观点/思维导图/交互图解/讲解视频 + 底部「↻ 换一批」切至费曼/红队/3 题自测/分享短文）与流式光标 `AiStreamCaret`。
voiceInput.ts: 由听写占用状态通知助理暂缓自动提醒。按窗口和草稿隔离听写。云服务首次使用前确认。切换内容时取消。草稿变化后由读者选择插入位置。
VoiceControls.tsx: 复用麦克风、音量、计时、完成与取消控件。长按时松手完成。
AnswerSpeechButton.tsx: 按引擎分句。合成和播放共用固定停止键。等待超过 200 毫秒再显示外圈。
AiChatPrimitives.tsx: 助理可查看本次绘图来源并取消。问答选区浮条通过 `createAiAnswerSelectionState` 延迟收起并在悬停/按下期间锁定，防止 `TextView` 失焦提前卸载。听写期间收起预测和发送控件。回车只完成听写。回答操作栏将消息编号和可读正文交给 AnswerSpeechButton。输入框聚焦且有建议时才绑定 Tab 和 Esc。组字和菜单优先。减少动态效果时立即定位新问题。提供工具栏和悬浮两种跳转布局。回底中间帧保持跟随，手动上翻立即暂停。以正文末端判断未读，不计入锚定留白。工具菜单公开展开状态。视频模式可打开语言、联网和画面设置。全面吸收 Orca + Cindy 交互体验：跨模态问答共享组件（含极简图标化回答动作条 `AiAnswerActionBar`〔左侧复制/存笔记/朗读/重试纯图标组 + 细竖线 + 一键画信息图/做视频纯图标 + 统一 `⋯` 更多菜单含「选风格画信息图…」与存笔记选项，右侧静音模型名〕、问答输入框 `AiUnifiedComposer` 含 8 套色板风格芯片、`/画图` 与风格中立 `buildDiagramPromptFromAnswer` 等全部共享原语）。
AiUserMessageBubble.tsx: 折叠长引文时通知会话。短引文完整展示。长划线可单独展开。窄侧边栏 AI 问答统一用户气泡与全量短标题映射器（柔和中性底色 `bg-secondary`、自动将所有内置/历史/自定义快捷模板折叠为图标+短标题并支持「提示词 ▾」展开、普通超长提问自动 4 行折叠），供音视频/文章/电子书三端问答共用。
AsrQuickPickerPill.tsx: 音视频问答无逐字稿时的单行状态胶囊与内联语音模型切换弹层（一键切换已装本机模型/已配云端语音或直达语音设置）。
AiImageArtifactCard.tsx: 极简 AI 问答内联生图结果卡片（支持点击放大灯箱预览、右键复制/下载图片，底部单一清爽操作行：左侧纯图标放大/下载/复制图片/定位，右侧「换风格重画」打开 `ImageGenSetupDialog` 与「做视频」），以及后台非阻塞生图进度条 `ImageGenProgressBar` 与失败卡片 `ImageGenErrorCard`。
ImageGenSetupDialog.tsx: 对称于 `VideoGenSetupDialog` 的信息图配置弹窗（2 列 × 4 行带三色色板风格卡片 + 完整设计说明 + 5 档画幅横向卡片 + 补充画面要求 + 设为默认勾选），供文章、音视频与电子书三端共用。
SettingsImageGenCard.tsx: 对话生图与视觉图解引擎配置卡片（带彩色品牌图标，支持火山方舟 Seedream、自定义 OpenAI 兼容/即梦 API、本机 Codex CLI、Google Gemini、OpenAI、硅基流动，支持拉取远端生图模型、8 套默认信息图风格与默认比例配置），挂载于 `SettingsAiPanel` 与 `SettingsAiScenarios`。
SettingsVideoGenCard.tsx: 保存默认风格、制作模式、画幅、语言、配音与模型。未指定时采用自由定制和 1080p。
AiVideoArtifactCard.tsx: 展示视频、分段耗时与发布包。回传本次重绘的风格、精修、单镜重做、分镜稿、画幅与转高清请求。
VideoChoices.tsx: 设置、日报、伴读和作品卡共享滚动菜单与选中状态。支持改写提示全文。联动主副语言并防止重复。
VideoGenPopover.tsx: 三类伴读栏共享视频进度条与失败卡片（登录过期/配置异常自动提升「去重新登录 / 去配置模型」为主按钮，降级重试为次级按钮；含窄栏配置弹层）。复用风格选择器。按次授权检索与原文配图。支持首镜预览、取消和重试。
VideoGenSetupDialog.tsx: 新建讲解视频。小窗口滚动设置区，确认按钮常驻。收起预设保留当前选择。支持手写提示、画幅、时长、制作档位、语言、字幕和配音。讲解侧重点、联网和配图仅对本次生效。
ProviderModelCatalog.tsx: Inline saved-model chip manager (collapses >8 saved chips with inline filter), Gemini model ID normalization (`normalizeModelId`), and remote model catalog fetcher (OpenRouter / OpenAI-compatible / Anthropic / Ollama) with real-time search, vendor/free quick filters, one-click pin/remove, and instant selection.
SettingsPrimitives.tsx: Shared zero-jitter SettingsSegmentedTabs, SettingsSwitchRow, SettingsSecretField (masked saved-key state + replace toggle), and splitModelId namespace/short-name formatter for Settings panels.
AgentModelSelector.tsx: 基于 `MagpieModelPickerPanel` 与 `MagpieEffortPicker` 的本机 CLI Agent 紧凑双胶囊模型与推理档选择器（带品牌图标、左侧厂商纵栏、收藏、搜索与自定义模型 ID 直选）。
AgentCliUpdateFailedDialog.tsx: 仅从设置页主动查看。吸收 Orca 失败诊断的 `SipDialog` 弹窗（展示升级版本差、完整执行命令、去 ANSI 清洗输出日志、一键复制日志/命令及重试更新）。
SettingsAiAgents.tsx: 手动检查与执行升级，行内显示结果。Local CLI Agent discovery (23 CLIs from Orca's setup/ACP registry) with brand icons, concurrency cap (1..6), live pool status & reset, smart release-feed update check & inline upgrade/copy/open controls, clickable login-command quick copy, native executable path override (`/agents/pick-executable`), collapsible supported CLI catalog, deduplicated model + native `modelEfforts` fetching, and Magpie-style AgentModelSelector.
SettingsAiScenarios.tsx: Per-scenario Provider, Model & conditional native reasoning-effort routing card covering all 9 AI workflows (including configurable List Title Translation defaulting to free Google Translate) plus `SettingsImageGenCard` and `SettingsVideoGenCard`.
SettingsAiPanel.tsx: Standalone Settings › AI 模型与路由 panel with compact default dialogue + image-gen overview bar (with brand icons), 1-click DeepSeek shortcut, clean account-only OAuth login UX for ChatGPT (SIWC) plus TokenDance / OpenRouter, Magpie-style effort pill, embedded `SettingsImageGenCard`, and 3 segmented sub-tabs (模型与 Agent / 按场景分配 / 自动生成).
SettingsUiFontCard.tsx: 外观与界面内的界面字体与字号卡片（两套中英混排预设「现代精密 / 人文书房」、NSH 原生 `setFontScale` 界面缩放、实时中英混排预览条与可直达「阅读与输出」的提示，并将中文/西文/等宽自定义字体选择器默认收进折叠区），注册定位点 `ui-fonts`。
SettingsAppearancePanel.tsx: 主题页挂载图标图鉴。通过 SipShell 就地编辑侧栏，使用顶部双子标签（主题与字体 / 侧栏与列表）挂载 `SettingsUiFontCard`、紧凑界面语言卡、分组侧栏栏目开关与分段列表密度+实时预览，注册搜索定位点 ui-fonts、language、sidebar、density。
ReadingProgress.tsx: 返回原段短暂标记视口锚点。连续滚动共用隐藏计时器。文章、精读和导读共用页脚与右侧进度。按正文比例记录回顶位置，重排后仍可返回。电子书和设置预览复用淡出计时。
ReadingProgressSettings.tsx: 选择进度样式。独立样文支持手动滚动与演示。可选 `borderedTop` 控制外部分割线。
BookLookupSettings.tsx: 读写电子书浮卡偏好。分开设置双击动作、选文翻译与目标语言。
SettingsReadingPanel.tsx: 嵌入 BookLookupSettings。Settings › 阅读与输出 panel，使用顶部四子标签（正文与布局 / 双语与翻译 / 音视频字幕 / 选文与导出）收敛阅读设置：双栏并排 `article-tabs` / `media-tabs`、独立 `阅读体验`（进度+计时器+后台预加载）、统一分段控件的双语与查词、集中管理的音视频字幕开关与 `SubtitleStyleEditor`、双列紧凑选文工具栏与拆分的金句海报/知识卡片（目录失焦/选中即存），注册锚点 reading-progress、article-tabs、media-tabs、prefetch、bilingual、subtitles、selection、poster；全局剪藏快捷键统一收归「快捷键」页。
SettingsVoicePanel.tsx: 系统音色优先显示当前选择与前十二项。Standalone Settings › 语音与朗读 panel with segmented sub-tabs for ASR (mutually exclusive local/cloud mode tabs + saved-key masking) and TTS (hydrated engine/voice/rate read-aloud settings with click-to-preview voice chips, sequence-token cancellation, and auto-save on ready engines).
SettingsSocialPanel.tsx: Pinterest 提供登录、退出和公开订阅。公众号设置打开时每秒读取本机冷却状态，关闭即停。 Standalone Settings › 社交平台 workspace ([X] [微博] [即刻] [知乎] [公众号] [YouTube] [B 站] [更多平台], with feature-flagged [小红书] via `SHOW_XHS_UI_ENTRY`) uniting account connection, inline per-platform subscriptions, X Bookmarks, WeChat MP dual-track setup, and collapsed advanced options.
SocialWechatTab.tsx: 公众号设置显示会话检测和直连冷却。到期恢复检测。保留极致了与自定义桥接设置。
WechatCatalogPanel.tsx: Discover › 微信公众号 panel offering instant 0-cost local filtering over 375+ BestBlogs & curated free WeChat feeds, with explicit on-demand Dajiala direct-subscribe (~¥0.14) and account search (~¥4, 10m cache) shown only when configured.
SocialXTab.tsx: Unified [X] tab in SettingsSocialPanel combining X account login, inline X creator subscriptions, X Bookmarks sync & rules, and progressively disclosed Official X API v2 (default-preferred with toggle) + legacy compat options.
SocialPlatformTab.tsx: Unified per-platform tab in SettingsSocialPanel for Weibo, Jike, Zhihu, and Xiaohongshu with clean connection status, follow batch import, inline subscriptions, and collapsed manual credentials.
SocialVideoTab.tsx: Unified per-platform tab in SettingsSocialPanel for YouTube and Bilibili with account connection status, one-click subscription/following import modal, and inline subscribed channels/uploaders management (quick add, filter, refresh, unsubscribe).
SocialMorePlatformsTab.tsx: [更多平台] tab in SettingsSocialPanel covering zero-config open platforms (Bluesky/GitHub/HN), inline subscriptions, and collapsed HN dual-track options.
SocialPlatformSubsCard.tsx: Shared inline per-platform subscription manager with instant link/@handle add, live search, clean `formatDisplaySocialHandle` display, group switching, mute toggle, unsubscribe, and jump to SubscriptionManager.
SettingsAnkiCard.tsx: 注册搜索定位点 anki。AnkiConnect URL/deck configuration, connection test, and vocabulary batch sync card mounted inside SettingsIntegrationsPanel.
SettingsIntegrationsPanel.tsx: 剪藏与 Anki 卡片先挂载。MCP 工具列表异步加载时不推移它们。
SettingsFeedsPanel.tsx: 复用 FeedGroups 与 SubscriptionManager，提供 860×620 订阅整理台与分组管理双标签弹窗（`FeedGroupDialog`）及设置页全类型订阅清单与 OPML / 订阅列表导入与文件导出。 Settings › Subscriptions & Folders CRUD panel.
SubscriptionManager.tsx: 更换筛选取消确认。失败项保持选中。仅成功且可恢复的项目进入撤销。跨模态订阅整理台组件（搜索、模态与平台筛选、24h新增/高频未读/已静默/异常沉寂智能筛选、多维排序、整行勾选、全选/反选、就近结果反馈、批量移组/新建分组/标已读/静默/确认退订与一键撤销恢复）。
SubscriptionManagerParts.tsx: BatchAction 决定忙碌反馈。确认区提示不可撤销的订阅。SubscriptionManager 的单行视图（`SubscriptionRow`）、筛选项（`FilterChip`）与底部批量操作坞/撤销条（`SubscriptionBatchDock`）。
subscriptionManagerModel.ts: createRowSearch 在筛选或排序变化后重建索引。输入只做匹配。SubscriptionManager 的纯数据建模、健康分桶与多维排序模块。
SettingsObsidianPanel.tsx: 发现页可传入筛选后的文件夹。发现、侧栏「本地文件夹」和设置共用本地文件夹弹窗，支持连续添加多个 Obsidian 仓库或 Markdown 目录，选择后确认并按来源编辑别名和写入偏好。
WeReadSettings.tsx: 书架弹窗与设置复用同步配置。列出暂停和隐藏的书并提供恢复。
SettingsBrainMcpPanel.tsx: 诊断卡片集成 Rearview 本地足迹账本（封闭词表计数、最近 5 条匿名路点与一键导出脱敏快照）。诊断卡片展示外部请求计数。展示回环连接和工具查询的实际结果。注册搜索定位点 mcp、doctor。先显示三项可复制示例。展开后显示全部工具。手动配置和测试默认收起。
SettingsAboutPanel.tsx: 版本标签只展示已知的应用与外壳版本。自定义网络书源由实验开关和口令控制。进入下载时立即显示忙碌按钮，避免延迟改变宽度。下载状态独占一行。后台下载失败显示原因。Windows 手动查询正式版，使用 ZIP 完整包。按设置返回的真实路径打开数据目录。注册搜索定位点 youtube、bilibili、storage。显示图片与书籍资料占用。分开清理。快捷键入口卡跳转至独立「快捷键」分页。支持连点应用图标 5 次解锁「实验功能（Labs）」开关卡片、点击版本号徽标弹出本版更新说明浮窗并在下载/重启前缓存 OTA Release Notes。Standalone Settings › 网络与通用 (proxy, RSS origin, live network diagnostics, optional YouTube WKWebView sign-in/sign-out card, shortcuts link, cache, data paths with Finder links) and About (native-first dual-track auto-updater with live byte progress bar, disabled 45s stall timeout, AbortController cancel, GitHub fallback, changelog, 使用指南, WeChat & Coffee Reward QR cards).
ShortcutRecorderControl.tsx: Rockshot 风格键帽录制控件（`KeycapGroup`、`ShortcutPillSwitch`、`ShortcutRecorderControl`），支持点击录制、固定槽位零抖动清空/重置与冲突互换提示栏。
SettingsShortcutsPanel.tsx: 说明栏目后退、前进和文末续读。按页面标注专注和全屏按键。支持自定义录制「文章专注阅读」快捷键（默认 `⌥F`/`Alt+F`，保留单键 `F` 与 `Esc`）。独立设置 › 快捷键分页，管理 5 项系统级全局快捷键（默认仅绑定 `⌥⌘O` 静默剪藏，其余留空按需录制；支持总开关、单项开关、冲突互换、恢复默认）及分组平台感知应用内快捷键速查。
SubscriptionRemoveDialog.tsx: 侧栏和发现页共用单条退订确认。按类型展示影响范围。失败可原地重试。
ArticleDeleteDialog.tsx: 区分列表移除与系统回收。文件回收失败时保留条目并允许重试。
GlobalShortcutHud.tsx: 按快捷键时选屏。在可用区域右上角显示不抢焦点的 panel，支持右侧独立「查看」动作与悬停暂停倒计时（点击左侧主体仅关闭）。
UpdateWhatsNewCard.tsx: 显示可滚动的本版说明。标题、版本标记与操作跟随界面语言。避让漫步栏与临时提示。
OnboardingArt.tsx: 原生画布叠加热气、水光、银杏叶和窗外雪。WGSL 绘制翻页。
OnboardingPodcast.tsx: AudioPlayer 播放本地英文示例。字幕点按定位。离页释放。
OnboardingOverlay.tsx: 关于页手动打开四季指南。提供播客试听、海外资讯双语试读、AI 伴读与主题对照。仅点击下载时获取离线模型。
SettingsJump.ts: icons 定位图标图鉴。支持定位到书内查词、阅读进度预览、文章和音视频标签组。注册当前设置卡片。取消过期定位。在布局提交后显示目标卡片或页首。
SettingsView.tsx: 设置搜索可直达应用图标。搜索双击查词直达书内偏好。按浏览器名称、翻译和连接码检索扩展。支持搜索阅读进度显示和三种样式。搜索文章或音视频标签直达对应开关。Mod+F 查找，方向键浏览，回车定位到卡片。Esc 先清空查询。窄窗用临时侧栏。返回按钮展示原文、节目或原栏目的标题。搜索框回车直达首项。4 组 12 项全屏设置中心（外观与阅读 / 内容与书库 / AI 与连接 / 系统，含独立「快捷键」分页），顶部内置全局设置搜索索引与一键跳转。
SipShell.tsx: 活动、图表、灯箱和登录宿主首次使用时挂载。剪贴板提示与浮层共用过渡。监听图标挑战。专注和弹窗期间延后提示。按灯箱当前页传入原帖。挂载学习助理与主动提醒。播放页专注时隐藏导航和节目列表。Esc 先收起画面。全局不展示本机工具升级提示。全局挂载视频下载窗口。书架接管本页查找与退出。承载侧栏与发现页的退订确认。发现页优先处理本地查找与清空。侧栏编辑优先响应 Esc。设置栏使用独立查找焦点。后退优先返回关联阅读、设置、预览和漫步。前进恢复栏目。统一分栏操作与命令面板。专注阅读不改列宽，切换频道时退出。重复按查找键可重新聚焦列表搜索。窄窗按需显示订阅侧栏。Esc 先关弹层，再收起侧栏或伴读栏。文章列表用 ⌘F 查找。弹窗接管最上层的操作提示。节目页用 ⌘F 搜索字幕，非编辑态支持 ⌘V 一键直读/预览剪贴板链接，并在窗口回到前台时展示无感剪贴板智能胶囊。裸单键快捷键严格按活跃视图作用域隔离（文章阅读 / 音视频 / 电子书 / 漫步 / 灯箱 / 动态卡片），知识本（含生词拼写）、书架、发现与设置页屏蔽文章/媒体单字母快捷键。全局挂载统一图片 `MediaLightbox`（Esc 最优先退出，支持 `←`/`→`/`H`/`L`/`Home`/`End` 翻页、`=`/`-`/`0` 缩放、`O` 在浏览器打开）。弹窗与全屏灯箱优先于播放器/列表快捷键。`T` 键在阅读与动态页循环切换双语对照模式。漫步视频进入全屏时保留原视图。提示不加装饰圆点。 直接进入阅读，测试窗口可注入海报渲染器。挂载词卡、工具设置、译文、分组管理与统一重命名移组弹窗（`SubscriptionActionDialog`）以及按需触发的全局 `SocialLoginDialog`。弹窗关闭后漫步页响应 `←`/`→`、`J`/`K` 与空格双向切换，阅读器可返回。提示避开翻阅按钮。Borderless desktop workspace shell.

WatchFolders.tsx: 浏览并选择多个目录（支持递归扫描子文件夹）。SipShell 启动定时检查，手动扫描共用去重逻辑。
WebDavSettings.tsx: 全站多端云同步配置卡片与后台静默同步钩子（useWebDavSync），在设置与书架弹窗复用，支持「云盘文件夹（iCloud / OneDrive / 坚果云本地盘，免密码一键开启）」与「WebDAV（坚果云安全页直达 + 剪贴板填密）」，提供 7 项同步内容范围开关（电子书/订阅分组/播客视频节目/已读收藏/跨模态金句/生词本/AI 阅读记忆）、子文件夹扫描开关与浏览目录入口，已配置时默认收起表单只呈摘要。
WebDavBrowserModal.tsx: 全局云端目录挑书弹窗，支持多级子文件夹钻取、本页筛选、单本「加入并阅读」与多选批量加入书架，兼容 WebDAV 与本机云盘文件夹。
ArtControls.tsx: 卡片与海报共用字体、比例等控件。设置复用 ArtToggle 整行开关。SipSwitch 显示状态。

FeedGroups.tsx: 导出 `resolveSiteFaviconUrl`（为 Newsletter/乔木精选/个人 RSS 解析站点 favicon）与 `SubscriptionMark`（首字彩色占位并在原生头像加载完成后无缝覆盖）、`openSubscriptionManager` 与预设状态；侧栏弹窗和设置页共用分组编辑器与全类型重命名/新建分组移入弹窗（`SubscriptionActionDialog`）。

PlaybackControls.tsx: SeekBar 禁用时禁止定位。拖动预览进度，松开定位。节目和朗读共用倍速浮层，分别保存选择。

DeepReader.tsx: 接入共享 `sipTts` 与 `TtsTransportBar`，支持按句拖动跳句、暂停态安全跳转、可搜索音色弹窗、最近 8 组历史、指纹持久化续播与自动跟随开关。
TtsTransportBar.tsx: 零抖动统一朗读控制条，提供可搜索音色触发器、按句 `PanResponder` 进度滑块（拖动预览、松手跳转且保持暂停态）、常驻跟随/定位回读按钮与实时倍速切换，供电子书、文章与精读面板共用。
TtsVoicePopover.tsx: macOS 支持打开朗读设置并刷新音色。与设置共用系统音色和加载状态。一站式可搜索朗读语音选择器弹窗（显式滚动高度防塌陷、左对齐锚点），按就绪态优先排列引擎芯片、标记当前朗读引擎、弹窗内直接切换模型与音色、一键直切引擎、未配 Key 引导、最近 8 组「引擎+模型+音色」历史（不含密钥、可清空）、macOS 本机音色加载、无损试听（试听中选音色自动恢复并续播）及全局持久化保存。

StudyDialog.tsx: 字幕导出沿用字幕字体和英文偏好。按实际译文启用导出选项。标明缺译句。字幕 PDF 导出可在后台任务中定位。字幕修改交给 applyEpisodeStudyDetail 保留当前收藏。章节、字幕轨、补译、校准、校订、导出、下载和队列共用一个弹窗。修改带上字幕版本。
SocialStreamView.tsx: 640 pt 居中纸感动态卡片速览视图。仅在聚合「全部动态」保留轻量「找博主」按钮，自动隐藏 `uid:...`/UUID 内部 ID 并修复时间戳隔点；支持按已订阅平台筛选、`SocialAvatar` 头像角标、长文 5 行收起、长引用 2 行收起、微博截断正文与引用按需点击拉取完整长文（`/social/weibo-hydrate`）、顶栏 `双语 | 中文 | 原文` 模式切换与 4 套排印样式、内嵌 `SocialVideoPlayer`、多外链展示、`MediaLightbox` 全屏多图灯箱、收金句、做海报、自定义 `SipTooltip` 与一键切回三栏精读。
SocialAvatar.tsx: 统一社交作者圆形头像与右下角 11px `PlatformIcon` 矢量平台品牌微角标组件，无头像时降级首字圆标。
PlatformIcon.tsx: 从各平台官网抓取并本地打包的 16 个官方 favicon PNG（Pinterest、TED、X、微博、Bluesky、即刻、知乎、Reddit、GitHub、Hacker News、Mastodon、Substack、V2EX、小红书、Threads、B 站）离线渲染组件，自动为透明底图标补齐浅色衬底，未知平台回退为简洁 Globe 图标。
BilingualArticleBody.tsx: 支持 `html` 与 `markdown` 两种源格式（单条列表项合并译文并支持 `zh-first` 淡化原列表文本）。双语和逐段揭示共用主题校色后的原文。出版级逐行/逐段双语对照正文渲染组件，纯排/批注/微底及仅中文/仅原文模式合并输出单一原生可拖选 `<TextView>`（同时支持中文译文自由选中、跨段跨语种连续拖选与双语划线高亮），遮罩模式展开后亦使用可拖选 `<TextView>`。
SocialVideoPlayer.tsx: 统一行内社交视频/GIF 播放器，展示视频封面与时长角标，支持即刻 `/social/mediaMeta` 与微博 `/social/weibo-video` 按需解析与过期地址自动续签、行内 NSH `<Video controls>` 播放、零打扰原生右键下载/复制链接、右上角呼起 `MediaLightbox` 全屏放大，以及解码受限时自动无缝切换 Safari UA `WKWebView` 内嵌播放或浏览器打开。
MediaLightbox.tsx: 放大后支持拖动。工具栏直接下载与复制。多来源图库可回到当前原帖。大图失效时重试预览图。基于 NSH `<Dialog>` 的统一全屏图片画廊翻页（`object-contain` + `pointerEvents: "none"` 穿透空白点关 + `←`/`→`/`Esc`/页码条 + 仅灯箱开启时生效的 `⌘C` 复制 / `⌘S` 下载 + 原生右键复制/下载菜单）与视频全屏播放（含自动 Safari `WKWebView` 降级）灯箱组件。
VideoDownloadDialog.tsx: 集中选择画质、字幕与烧录字体。预览单集双语字幕。支持换句和调换行序。提示缺译条数。回车确认，Tab 交还控件焦点。确认后将任务交给下载浮窗。
MediaDownloadDock.tsx: 按任务起始时间排列。阶段变化时保留行高。支持收起与取消。已知比例使用原生过渡。等待时撤销过期速度。
SocialLoginDialog.tsx: 等待清理后再打开系统登录窗。切换或关闭时作废旧回执。手动保存前调用 manualSignIn 校验两栏。隐藏输入与底层异常。
YouTubeLoginDialog.tsx: 基于 SipDialog 的 YouTube 可选登录弹窗（macOS 内嵌 Safari UA `WKWebView`，Windows 独立 `WebView2` 窗口共享 `Sip/webview2-login` 登录态与 Sip 代理；过滤重定向取消误报），供 `SettingsAboutPanel` 与 `MediaWorkspace` 机器人校验兜底一键调用。
BilibiliLoginDialog.tsx: 基于 SipDialog 的 B 站一键登录弹窗（`passport.bilibili.com`，macOS 内嵌 Safari UA `WKWebView`，Windows 独立 `WebView2` 窗口共享 `Sip/webview2-login` 登录态；过滤重定向取消误报），供 `VideoPlatformHub`、`SettingsAboutPanel` 与 `MediaWorkspace` 调用。
TedLoginDialog.tsx: 基于 SipDialog 与 macOS、Windows 原生独立 OAuth 窗口（`auth.ted.com/session/new`，支持 Google / Apple / 邮箱登录）的 TED 登录弹窗，含窗口存活感知轮询、登录后自动同步「TED 最新演讲」最近 8 条双语视频到视听库、非 macOS 降级说明，供 `VideoPlatformHub`、`SocialVideoTab`、`PreviewDrawer`、`DiscoverView` 与 `MediaWorkspace` 调用。
VideoPlatformHub.tsx: 挂载于 `DiscoverView`「视频与播客」Tab 顶部的 YouTube、B 站与 TED 统一入口面板，支持外部指定平台切换与片单导入触发，提供三平台登录态展示、一键导入我的订阅/关注/片单弹窗，以及频道/UP 主与单视频双模式搜索直达 `MediaWorkspace`。
JikeFollowsDialog.tsx: 共享 `SocialFollowsDialog` 实现的即刻、微博、知乎与 Reddit 关注/社区导入弹窗（`JikeFollowsDialog` / `WeiboFollowsDialog` / `ZhihuFollowsDialog` / `RedditFollowsDialog`），支持切换用户与圈子/超话/专栏/社区 Tab、本地实时筛选、单条预览、多选勾选与节流顺序批量订阅。
StatsView.tsx: 以条数显示文章与单集收藏总数。跨模态学习统计工作台（全语义配色、880px 统一栏宽、嵌入单行时段栏）。整合播客视频、图书、文章、动态、金句与生词；提供 24 小时 Canvas 生物钟、多模态配比、耳朵/词汇成长、可点回放年热力图与 AI 学习画像。

XBookmarkDeleteDialog.tsx: 移除原文后刷新 X 书签与站内收藏。基于 SipDialog 的自定义双选删除弹窗（仅从 Sip 移除并记墓碑 vs 同步取消 X 端书签）。
MediaStreamDialogs.tsx: 视听流管理弹窗集合（`MediaLinkImportDialog`、`MediaRenameDialog`、`MediaDeleteDialog`），基于统一 `SipDialog` + `SipDialogFooter`、带边框与剪贴板一键粘贴/清空的链接输入框、实时平台识别微标与支持站点卡片。

SettingsLibraryTransferCard.tsx: 注册搜索定位点 transfer。在订阅设置中导入其他稍后读服务的书库。
SettingsClipperCard.tsx: 展示乔木剪藏 Chrome 扩展推荐、商店入口与备用连接码复制。
EpubMakerDialog.tsx: 编排文章和转写章节。预览封面后导出 EPUB。

BookSourceManagerModal.tsx: 由 Labs 口令开关门控。方案 A Legado 3.0 书源管理与导入弹窗（Picker-First 本地 `.json` + 订阅 URL 预检、四象限健康度雷达、测速/停用/移除、原生 WebKit 人工验证同步 Cookie 闭环）。
DiscoverNetSourcesTab.tsx: 由 Labs 口令开关门控。导出可复用的 `NetBookCover`、`NetSearchResultsPanel`（含无盗版说明与引导卡片）及「发现好书 › 网络书源」榜单浏览视图（`exploreUrl` 发现榜单与分类弹窗）。
BookSourceReaderControls.tsx: 由 Labs 口令开关门控。阅读器顶栏锚定换源胶囊（仅 `format === "legado"` 显现）、换源抽屉、后续 50 章缓存与零偏移 Spine EPUB 3 固化弹窗。

[PROTOCOL]: Update this header on change, then check AGENTS.md
