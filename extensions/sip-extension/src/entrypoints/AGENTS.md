# extensions/sip-extension/src/entrypoints/
> L2 | Parent: ../../AGENTS.md

welcome/: [Chrome 固定指南](welcome/AGENTS.md)。专属侧栏引导用户固定。按真实状态展开试读。
background.ts: Safari 仅接受工具栏的独立伴读请求。核对来源标签和窗口。创建失败时回退网页抽屉。仅允许来源网页主框架请求云端合成。注册首装引导和单次提醒。维护 sip-sidepanel-lifecycle 端口表，再次按下伴读快捷键同步发送 CLOSE 收起侧栏（保留首次打开的用户手势）；维护 sip-shortcut-recorder 端口集合，录制期间拦截自身命令并回传 COMMAND_INTERCEPTED。新增 SIP_QUICK_PROMPTS_GET / SIP_QUICK_PROMPTS_SAVE 并于配对成功时自动对齐。YouTube 剪藏校验来源后按单集导入。关闭自动转写。统一经 runtimeRouter.ts 分发独立模式与 Sip 桥接请求，支持 OAuth、独立模型测试与模型列表拉取（`SIP_FETCH_STANDALONE_MODELS`）、多配置云端 ASR 增删（`SIP_CLOUD_ASR_DELETE`）、离线同步、离线词典统计与安全抓图通道。管理 Chrome 侧栏麦克风授权弹窗（`SIP_REQUEST_MIC_PERMISSION` / `SIP_MIC_PERMISSION_RESULT` / `SIP_OPEN_MIC_SETTINGS` / `SIP_OPEN_OPTIONS_MEDIA`）并在关闭时广播取消。接受弹窗与设置页发起的本机语音模型安装。分开提交批注和划线译文。在浏览器命令回调内打开 Chrome 侧栏，支持 Alt+Shift+Q 与选区卡快速追问（`SIP_ASK_SELECTION` / `SIP_TAKE_PENDING_QUOTE` 透传译文、来源引擎与问题）及 Alt+Shift+T 选区优先翻译。提供 SIP_AI_CATALOG、SIP_VOCAB_SPEAK 与网页划线自动带入笔记通道。伴读抽屉和剪藏回执各自跟随原标签。分开处理剪藏写入和打开。
content.ts: 已禁用的网站拒绝伴读正文请求。所有快捷键接入 customShortcuts 并支持可逆开/关切换（伴读抽屉、选区翻译卡、双语对照与知识检索，即使焦点在扩展浮层内也可收起）。YouTube 播放页单独标记视频，切页更新控制栏。向后台传递已选正文和可确认的署名与首发时间。按来源页读取选文并定位已存划线。核对原标签和地址后启动语音。划词操作条默认关闭，支持切换操作条或即刻译，并响应 Alt+Shift+T / Alt+Shift+Q / Alt+Enter 与伴读引用。按站点和页面偏好挂载悬浮球。仅本页隐藏在刷新后失效。提取网页原文和视频上下文。为选区卡读取独立引擎。划线保存后同步推送给伴读侧栏与抽屉。划线、伴读和剪藏回执跟随来源页。
yt-bootstrap.content.ts: 在播放器启动前向页面上下文加载字幕脚本。
popup/index.html: 先加载共用样式，再加载 Safari 样式。工具栏挂载点。
popup/safari.css: Safari 弹窗按 376px 请求宽度。最窄 256px 时优先保留完整操作名。按阅读、网站设置和本机连接分组。
popup/style.css: 共用伴读操作行与窗口按钮。方案 1 极简原生菜单样式。固定 24x24 品牌图标、零左竖线、零悬停抖动。
popup/main.ts: Safari 显示系统按键符号。方向键可选择阅读动作。连接入口置底。独立伴读请求带来源标签和窗口。已选服务后提供正文或双语朗读入口。未固定时提供指南入口。方案 1 场景自适应弹窗。底部提供极轻的公众号/请喝咖啡与下载/关于入口。未连接态引导下载 Sip 桌面客户端。域名主标题加图标角连接圆点，划线/生词副标可点击直达侧栏对应 Tab，实时读取浏览器真实快捷键并在未绑定/冲突时给出一键修改入口；非视频页直出「划词操作条」三态开关、微动效演示卡与可自定义按钮芯片；最底端收拢极轻的「生词样式与更多偏好」折叠区（含下划线/淡底/强调实时预览、恢复网页划线与悬浮球开关）。文件转写仍使用 `?files` 独立页。
sidepanel/index.html: Chrome 侧栏和 Safari 伴读窗共用挂载点。
sidepanel/style.css: 侧栏与独立窗口填满视口。
sidepanel/main.ts: Safari 按原窗口查询活动页。剪藏前复核来源标签与地址。接入 sip-sidepanel-lifecycle 端口上报窗口/标签并响应 CLOSE 命令收起，支持自定义快捷键焦点在侧栏内直接收起。Chrome 侧边栏。核对活动标签与地址后恢复网页伴读会话，并消费待带入划线和待引用选文。选文和原句定位限定在原标签。
mic-permission/: 独立麦克风授权弹窗页面（index.html / style.css / main.ts），解决 Chrome 侧栏无法弹出 getUserMedia 授权框问题；授权后自动关闭并聚焦原窗口。
options/cloudTtsSettings.ts: 切换本机和云端服务。试听草稿。单独保存每家服务的模型、密钥和音色。
options/index.html: 完整设置页挂载点（`open_in_tab = true`）。
options/style.css: 提供云端朗读对话框。参考乔木剪藏双栏布局 × 素白极简视觉体系（思源黑体默认、零左竖线）。
options/main.ts: Safari 单列网站和系统的麦克风授权路径。支持 6 项组合快捷键点击直接录制（不拦截 isComposing、实时修饰键回显、经 sip-shortcut-recorder 拦截自身 chrome.commands、被浏览器/其他扩展占用时及时提示并提供手动选键兜底）、冲突检测、单项清空/恢复及全部恢复默认（保留 Chrome 快捷键页入口）。新增「快捷提示词」管理页（与 Sip 桌面端双向互通，支持新建/编辑/排序/分类筛选/搜索/两步删除与恢复默认）；升级「关于 Sip」页，提供 Homebrew 一键复制命令、macOS / Windows / Linux（预览版）完整下载入口、强化版公众号（含一键复制公众号名）与请喝咖啡（暖调卡片 + GitHub Star 备选）双二维码卡片、作者链接页脚及侧栏底部常驻支持弹窗入口；未连接态提供下载客户端入口。区分整体缩放和播放器逐行字号。与伴读侧栏共用排版控件和预览。独立扩展设置页控制器，按双栏布局管理本机连接与可编辑三连击快捷键（默认 t/b/s/h）、AI 伴读三分页（模型与 CLI 弹窗配置及模型拉取 / 6 场景路由分配 / 角色与排版）、四块弹窗式 ASR 语音识别管理（本机 Sip 模型 + 推荐/已添加云端多配置）、本机与云端朗读 TTS（模型/音色/语速/试听/本机模型安装）、本地文件转写页入口与浏览器麦克风授权状态、人话网站规则、翻译划词与导入导出。

[PROTOCOL]: Update this header on change, then check AGENTS.md
