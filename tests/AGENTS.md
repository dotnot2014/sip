# tests/
> L2 | Parent: ../AGENTS.md

FontManager.tsx: 用合成设置复现文章排版。拦截字体下载、移除与写入。
FontManager.test.tsx: 检查当前字体回退、取消、失败回滚、导入清理、按需预览和下载期间改选。
ArticleInk.tsx: 同屏排版合成 HTML 原文与修复稿。
ArticleInk.test.tsx: 验证嵌套字色、链接、标记和切换主题后的正文对比度。
Subscriptions.tsx: 为 App.test.tsx 提供内存订阅和节目。保留原生的搜索与设置接口。
Folders.tsx: 在内存保存分组。 模拟本地文件夹与文章。隔离磁盘读取。
Folders.test.tsx: 中文导航断言固定 zh-CN。验证分组弹窗和设置共用顺序、书房导航与音视频入口。 验证建议、浏览、改名、取消移除与切换来源。

Shelf.tsx: 模拟未评分书、断网和延迟书源。双书架独立测试窗口。生成大书架，替换网络请求。
ReadingProgress.test.tsx: 验证短文、回顶后重排与返回、右侧淡出、隐藏续读及伴读标签恢复文末。
ReadingSettings.test.tsx: 验证搜索定位、滚动演示、窄窗预览和偏好恢复。
Shelf.test.tsx: 验证章名截断、百分比和固定版式页码。验证筛选后拖入、侧栏多文件与单本打开。验证两书架查询隔离。验证键盘、切换视图与阅读原路返回。覆盖作者检索、换词、空清单与失败反馈。验证书籍详情和分章时的全书数量、弹层关闭、大书架、书摘、返回、暂停同步、隐藏与恢复。

Selection.tsx: 合成文章、书籍和字幕。隔离翻译和收藏写入。
BookSelection.tsx: 记录画布跳转和 PDF 重排命令。模拟书页事件、受控翻译和生词写入。
BookSelection.test.tsx: 验证四语目录、跳章与返回、窄窗布局和切书清空。验证标签与引擎回读、快捷键、故障和迟到请求。
Selection.test.tsx: 验证工具位置、笔记、选色、生词、金句去重、原书定位和返回节目。

Edition.test.tsx: 分步检查乐观写入、迟到精编与回滚。验证窄窗速览偏好、重试、切期与换批。换篇自动续译。精编断开后独立补译。补译保留已读与原文，登录与重试可见。验证冷启动、窄窗、翻期、反馈恢复、迟到精编、分组顺序和返回原行。
Edition.tsx: 按宿主事件回复失败和精编请求。记录行为载荷和次数。模拟首次反馈失败。模拟换篇期间补译、精编断开与登录失效。本地两期简报、长文与聚合消息。测试延迟和失败写入。
Walk.tsx: 按单集和起止时间模拟原声。 无浏览器时注入原生图片渲染器。以四类合成内容挂载 SipShell。模拟字幕与词典。
Walk.test.tsx: 用固定抽样点验证文章与播客权重、未读过滤与去重。验证词卡暂停、原声和续播。 验证点按词卡外部关闭。 验证英文界面字标独立于译文、工具隐藏与恢复、译文选词、生词出处、字幕翻译、换书、译文补全、对照、海报复制、双向历史回看、左右箭头与 J/K/空格键盘切换、弹层拦截和返回。


VideoDownload.test.tsx: 右键打开唯一入口。对比任务中心与浮窗的并发顺序。验证双语行序、原文、缺译、换句和下载参数。覆盖字体缓存、记忆选择、进度、收起、取消和迟到预览。
MediaReading.test.tsx: 覆盖三个自选标签的所有组合、两处开关、持久化和回退。验证四语言窄栏的五个标签与工具、换位拖拽、专注返回、长文重排和问答草稿。
AudioPlayer.tsx: 截取媒体导出字体。在独立窗口挂载双语音频。可切换空轨、首行顺序和延迟译文。
AudioPlayer.test.tsx: 保留卡片并开启导读后比较四个入口的 PDF 字体。验证重听、跳句、换位与专注往返共用播放器。核对窄窗、校准和译文到达后的状态。
Player.tsx: 用隔离存储回读保存请求中的伴读标签。支持长精读、长导读、上下与左右布局场景。用同一组中英字幕验证预览与导出行序。模拟字体下载延迟和合成分轨任务。模拟万句字幕轨和单句校订。模拟上一版标识。提供离线合成视频节目与精读窗口。

Player.test.tsx: 视频只显示画面叠加开关。无译文时只开放原文导出。中文导航断言固定 zh-CN。验证双语搜索、手动翻阅、时间映射、漏译、校订与导出。 验证恢复上一版和切回。验证万行字幕定位和单次重新识别。验证全屏往返、语速分离、逐句控制和引擎选择。
SocialLogin.tsx: 用受控回执挂载社交登录弹窗。记录会话编号。
SocialLogin.test.tsx: 验证取消、过期回执、切换和清理失败。验证手动输入不误存或回显。
manualSignIn.test.ts: 用虚构文本验证两栏拒绝导出文件，提示不包含输入。
SocialStats.tsx: 提供动态订阅、单篇预览和跨模态学习统计的离线隔离窗口。
SocialStats.test.tsx: 验证逐图失败提示和重试。验证动态卡片流、人物搜索、动态开关显隐、公众号/RSS 正文内联图片与引用图片全局灯箱及缩放/首尾快捷键、单篇预览直读与返回，以及跨模态学习统计工作台。
Theme.test.tsx: 验证五套四字界面主题、设置页与侧栏一键明暗切换及默认霜银琥珀配置。
CommandSearch.test.tsx: 验证长清单末项、输入锚点、命令切换、组字与回车操作。验证导出失败提示和四语言命令、卡片与链接。校验推荐书目按需读取。校验仅本地与切回联网的调用次数。验证四语言分类与重试、手动刷新与去重。验证面板高度与滚动边界。换词后保留分类和平台。区分空结果与断网。验证快慢来源独立返回、失败重试、首项键盘选择和滚动跟随。
DiscoveryFlow.test.tsx: 验证节目语言和分类筛选。核对多页博客筛选、续查与重试。验证目录故障隔离、查找、恢复筛选和取消退订。单条退订确认覆盖失败重试和防重复提交。
SubscriptionManagement.tsx: 区分节目的中文标签与译名。模拟博客分页和后续页重试。可按需生成 180 个节目和精选源。提供独立目录与单条退订故障。隔离登录与推荐。模拟笔记导出错误。记录推荐书目读取。汇总五个模拟来源的检索次数。模拟手动刷新、慢频道和分区失败。模拟慢搜索、同词重复提交和部分写入失败。为全类型订阅管理、探索发现预览/Readwise榜单、Cmd+K 搜索及侧栏模块显隐开关提供离线隔离窗口。
SubscriptionManagement.test.tsx: 验证直达目录跳过演讲、推荐断网停止、手动重试和订阅包换列。命令和订阅断言统一使用简体中文。覆盖 ⌘F、⌘K、乱序响应、原词重试、部分成功与撤销边界。验证目录与已订阅源分离、探索发现书店式浏览/预览/Readwise榜单/返回、Cmd+K 回车直接搜索、X 书签显隐开关及设置页全类型订阅管理。
SettingsRedesign.tsx: 记录模拟本机工具的检查和执行次数。内存中单航道（singleflight）初始化并模拟 Claude Code (3 档)、Codex CLI (带原生 `modelEfforts`) 与 OpenCode (30 档) 本机 Agent 及设置持久化，隔离验证设置重设计交互。
SettingsRedesign.test.tsx: 核对 Windows 启动、手动更新和行内反馈。验证方向键、Esc、按卡片定位与临时侧栏编辑的两种退出路径。验证大量 Agent 模型默认折叠与关键词搜索选型、按模型条件显露原始原生推理档（无推理档模型自动隐藏）、8 大场景路由（含知识卡片与双语对照及条件推理档选择）下拉搜索分配及设置左栏全局搜索直达。
SidebarOrder.tsx: 为侧栏跨模态分组折叠、四维排序、本地多文件夹导入与书房三项聚合导航提供离线隔离窗口。
SidebarOrder.test.tsx: 验证侧栏分组默认折叠、四维排序切换、拖拽命中计算纯函数、多本地文件夹连续添加及书房标签页显隐联动。
SidebarVisibility.test.tsx: 固定简体中文核对剪藏标签。验证侧栏模块纯显隐规则（auto 空集合、showHn 继承与独立覆盖、空分区自动收起、回退路由）及原地编辑模式勾选隐藏/恢复默认流程。
DesktopFiles.test.ts: 核对文件 URL 还原、保留字符、系统文件操作文案。
MotionPolish.tsx: 隔离挂载 SipSwitch、SipSegmentedControl、SipCopyButton、SipChevron 与 SipCountingNumber 的测试夹具。
MotionPolish.test.tsx: 验证 `src/utils/motion.ts` 的 `reduceMotion()` 退化与按压缩放契约，以及 `SipSwitch`、`SipSegmentedControl`、`SipCopyButton`、`SipChevron`、`SipCountingNumber` 的状态切换与无障碍语义。
SubcastAbsorption.test.tsx: 校验 A4 内嵌字体许可。验证字幕导出语言和有效句数。验证从 SubCast 吸收的中文词边界折行、词级时间推进、并发空洞与直播未开播检测、字幕颜色与观影场景预设、跟读词级比对与停顿时长、A4 PDF 原文与改写选择、文件名显示以及播放器内实时样式编辑器交互。
UxAuditFixes.test.tsx: 检查快捷键平台、隐藏搜索、切换频道、末篇边界和自动主题。
Recommendation.test.tsx: 模拟延迟和乱序写入。验证同源防重、分页、预取与跨栏目详情载入。
StreamInteraction.test.tsx: 验证延迟正文、收藏与已读的并发操作，区分首次同步与空搜索。
CoreReliability.test.tsx: 覆盖列表已读与后台预取。验证阅读器退出进度刷盘串行门禁、跨全频道与前后台切换阅读心跳必刷与防后台虚增、短摘要个人 RSS 非阻塞单次全文补抓、列表突破 120/200 上限的 offset 分页与 J 键按可见筛选列表预取导航、单源刷新零冗余 bootstrap、500 段长文划线 AST 纯函数注入性能、个人/动态源未读角标实时同步、中文周刊跨行 HTML 标签防双语误判、CLI Agent 路由自愈及双语对照统一单 TextView 跨段选中与译文划线。
CindyAbsorption.test.tsx: 验证从 makecindy/cindy 吸收的流式 Markdown 自愈、滚动跟随意图与程序滚动保护窗、对话工作节奏条分类、SipButton 4s/45s 慢网与超时解锁状态机、以及后台辅助模型健康监控与轻量思考档降级。
Updater.test.ts: 检查 Windows ZIP 地址和防降级规则。验证原生内核优先于 TSX 热更的更新判定、错误显露（不误报最新版）、字节与百分比进度文案格式化以及 AbortError 识别。
ReleaseNotice.tsx: 在最小桌面窗口挂载 0.5.1 说明卡片，不请求网络。
WhatsNew.test.ts: 验证相邻两版的四语离线说明、手动查看与关闭。覆盖静默首装、升级去重及热更缓存。
AiMemory.test.ts: 验证记忆模板、表单回读与主题评分。覆盖四语标题、跨级继承和多行注释。
Bilingual.tsx: 用合成长文挂载真实阅读器。记录逐批请求并控制首批响应。
Bilingual.test.ts: 验证分批边界、漏译重试、预取缓存与切文后停止请求。
ArticleFulltext.test.ts: 验证纯图 RSS 载荷的可见文本长度判定、跨 `personal`/`newsletter_pool`/`qiaomu` 来源的自动全文补抓策略、截断摘要识别以及防正文降级保护。
Ted.test.ts: 验证 TED 演讲/主题 URL 识别、剪贴板分类标签及官方 `auth.ted.com/session/new` 登录入口契约。
ClipsHub.tsx: 在 SipShell 中打开剪藏混排的文章和单集。
ClipsHub.test.tsx: 验证混排顺序、切换和刷新。
ClipsNarrow.tsx: 以实际 StreamList 打开空剪藏。文件选择和目录发现留在内存。
ClipsNarrow.test.tsx: 验证 250 点栏宽、四语、字号放大及导入操作。原生窗口另存截图。
aiChatNotes.test.ts: 校验多选顺序、会话切换和批注正文。
EmptyState.tsx: 在 320px/250px/280px 窄列 `Scroll` 内挂载三按钮 `SipEmptyState` 的几何布局夹具。
EmptyState.test.tsx: 验证窄列下 `SipEmptyState` 按钮自动换行且零裁切、零横向溢出。

VideoSetupDialog.tsx: 预载首访与日报模块，独立挂载讲解视频配置弹窗。隔离模型和真实制片任务。
VideoSetupDialog.test.tsx: 六种新拍法同时可见。逐一选择不提交，确认后保存完整提示。校验展开、改选、收起与重开时的选中项。小窗口滚动至末项再确认。验证风格全文写入和单次授权。
VideoStudio.tsx: 预载首访与日报模块，窄栏挂载视频配置与作品卡。回显发往任务入口的风格和来源。隔离外部请求。
videoCaptionWrapCases.mjs: 核对口播数量的起音、缺时钟回退和长数字折行。验证双行译文的专名、数量和句首断点。模拟越界和 WebKit 内联盒高度差。核对倒放、字体重载和高亮切换。
videoStageLetteringCases.mjs: 检验移动题注遇到字幕时的整组上移、退场、试绘复查和失败回退。
videoStageMatteCases.mjs: 核验离屏纹理的边缘、透明孔、半透阴影、原型复原和像素预算。
videoStageFadeCases.mjs: 核验渐变白闪探测、画笔精度、合成模式、跳帧、异常复原和原型隔离。
videoStageTraceCases.mjs: 核对静止对照曲线的共同横坐标、起音、跨引擎线宽、回放、窗口和跳过条件。验证原画路径和画笔恢复。
videoStageFontCases.mjs: 验证阴影透明度、按笔补偿和预检可见性。区分漏写字号单位与合法字重。复核误填宽度和字号字色互换。仅同一标签的阴影共享复原字号。
videoStageParticlesCases.mjs: 验证跳帧、弧线路径、机位投影、离焦亮度、加速图层复用与二维回退。核对单点出画后的稳定性和交替点群的取样比例。核对透镜取景和印版隔离。
videoStageLegendCases.mjs: 验证同列图例、小标题和入镜时刻。检查原色、跳帧、渐隐、画笔恢复及合读取色上限。
videoStageContrastCases.mjs: 验证横竖屏图注和编号随底色同步换色。检查静态淡印、细字补偿和倒放交接。核对合读取色上限。
videoStageMarginCases.mjs: 检验下角边注的稳定留白、字幕边界与冲突保护。核对拼图、录制和倒放坐标。验证密集镜头的采样上限。
videoStageEntryCases.mjs: 验证入镜错开显字、顶角交接和静止叠字复检。排除同字、数值、描边与缺帧。限制总补采次数。
videoStagePlateCases.mjs: 验证双语留白、并排底板、跨镜入场与嵌套读数。保护画外物体、镜头运动、复杂轮廓与小字。
videoStagePanelCases.mjs: 验证横竖屏投影的字序、曲线、边界与跳帧一致性。保护倒影、翻页、隐字和未完成的绘制。
videoStageFixture.mjs: 用 Node 载入真实舞台脚本。按原生顺序组合图注与逐字题注复测。模拟画布、坐标变换和像素。检查原型复原与拼图配色。
VideoStage.test.mjs: 验证逐字题注、离屏纹理裁切、渐变淡出、曲线对读、点群重绘、脚本解析、重复原话的实测起音与指定次数、跨镜速度、投影方向、标牌轨迹、字号字色互换、单位避让、倒放、取景与补画。核对整句排版、双语停顿与窄屏回退。验证彩色图例暗边、角标取色、成组图注换色、边注位移、跨镜过渡、百分比坐标与录制一致性。覆盖字幕遮挡、贴图灰底、读回上限、故障镜号与本镜重采样。
VideoStudio.test.tsx: 检查折光、铜版和粒子提示的名称与重绘。验证自由定制、预设全文与名称映射及历史兼容。重绘和改写隔离单次偏好。覆盖原文、语言、字幕、联网、配图、发布素材、单镜重做与画幅复用。
BriefingMiniPlayer.test.ts: 验证可拖拽悬浮播控条的持久化 JSON 解析、边界与标题栏安全区钳制、自由落点锚边记忆、缩放重钳制，以及早报口播段落封面与标签透传。
BriefingStudio.tsx: 预载首访模块，供 macOS 和无头测试使用。用两条精读与两版成片验证日报新建、重绘请求和偏好。
BriefingVideo.test.ts: 验证日报预制限制、偏好和进度文案。整期、单篇和重绘选择不提交。确认只送最后一项及完整折光提示。取消清空草稿。

Navigation.test.tsx: 验证同栏目的多次直达、未读续读与组外节目往返。验证跨页未读与节目组检索。覆盖回顶、相邻项、写入失败和切文竞态。验证从设置、其他栏目返回原文章、段落与搜索结果。
SavedHub.test.tsx: 核对启动时剪藏与导入数量、X 书签乱序回包。验证文章和音视频收藏的实时计数、切换与取消。覆盖预览重开、删除与跨栏撤销、频道续查、跨页检索、重复提交及标签、字幕与详情迟到。核对重扫和卸载文件夹后仍有效的收藏。验证云同步后的反向操作和删除期间返回的旧分页。
ReaderScale.tsx: 独立预置文章和音视频标签，记录文章标签写入。可核对文章导出字体。记录两处拖入入口的原始地址。用文件总数和未读数不等的样本校验剪藏计数。分开保存文章和单集收藏。提供跨页播客、视频与独立 X 书签。本地书籍样本用空画布验证往返。用文章和节目 ID 模拟全局直达。模拟延迟、拒绝写入已读。模拟设置中的手动更新结果和进度。用百段编号长文复测重排。模拟另一设备批量已读和分组末集带字幕。用合成订阅和文章挂载 SipShell。模拟大库阅读、换栏和收藏。
ReaderScale.test.tsx: 验证文章标签四种组合、关闭回退与临时笔记。验证换栏读到文末和切文后的页脚数字。校验文章导出的中英文字体。验证阅读与专注模式不出现工具升级浮卡。验证重排后的阅读位置。验证专注、伴读和字幕命令。覆盖同步后跨页阅读、查找节目、保留播放、输入焦点和窄窗。验证千条订阅的挂载上限、滚动、切换、分组和隐藏恢复。

mediaContextMenu.test.ts: 验证统一下载入口、直存音频和进度兼容。
globalShortcuts.test.ts: 验证系统快捷键。
GlobalHud.tsx: 模拟网页剪藏。测试剪贴板与用户数据隔离。提供可点击「查看」测试入口与 Toast 动作回显。
GlobalHud.test.tsx: 验证多屏定位、后台提示、前台接管、定时消失以及前后台「查看」直达与卡片主体仅关闭。
AiErrorGuidance.test.tsx: 验证错误卡片、对话与任务中的恢复引导。
ActivityCenter.test.ts: 校验导出字体传递与任务隔离。验证 PDF 导出切换状态、失败和定位文件。验证产出与后台任务的分栏。
AiArtifacts.test.tsx: 验证导图、SVG 与 HTML 画布。
AmbientRecall.tsx: 为笔记测试提供记忆卡片和返回入口。
agentUpdates.test.ts: 手动检查和执行独立。防重复点击并保留重试。
OrcaAbsorption.test.tsx: 验证交互组件和按条目订阅的状态。
AiErrorGuidanceFixture.tsx: 向错误引导测试提供可复现的失败场景。
NotesUx.test.tsx: 验证笔记与记忆卡片的点击、关闭和返回。
HnSummaryV2.test.ts: 验证讨论速读及列表文本解码。
TtsUnified.test.ts: 验证跨阅读场景的朗读行为。
highlightAnchor.test.ts: 交叉、空格、换色、移动和替换文档不复用过时位置。验证选文锚点的重定位。
I18n.test.ts: 验证界面语言切换和翻译。
articleContextMenu.test.ts: 验证文章右键菜单。
vaultAssetVideo.test.ts: 重开应用后刷新本地剪藏资源地址。验证视频封面、路径加号和 Markdown 缩略图。
UiTypography.test.ts: 验证界面字体中英混排栈顺序、不抢占中文、macOS/Windows 默认值、预设识别与字号缩放钳制。
ArticleChatNotes.tsx: 暂停首篇笔记追加。记录两篇合成文章的保存内容。
aiChatNotes.test.ts: 验证历史裁剪、迟到回执、部分失败重试与切篇后的草稿隔离。
NoteMarkdown.test.ts: 验证批注 Markdown 展示归一化（CRLF/CR、行首 `• ` 转列表并保护围栏代码块）。
BookNoteMarkdown.tsx: 模拟 AI 伴读逐条保存延迟与失败。隔离挂载 `BookReaderInspector` 本书笔记栏，记录保存的批注内容。
BookNoteMarkdown.test.tsx: 验证从存笔记菜单多选并合并。覆盖换书期间保存的回跳位置、部分失败重试与提炼超限。验证电子书批注与 `SelectionBar` 写想法支持多行 Markdown 编辑、保留换行与渲染。
SocialWechatTab.tsx: 用合成 RPC 挂载 SettingsSocialPanel。模拟登录过期、后台频控和自然到期。
SocialWechatTab.test.tsx: 验证登录检测边界、冷却禁发、设置页同步恢复与配置保留。

[PROTOCOL]: Update this header on change, then check AGENTS.md
