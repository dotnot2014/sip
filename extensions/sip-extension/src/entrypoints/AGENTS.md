# extensions/sip-extension/src/entrypoints/
> L2 | Parent: ../../AGENTS.md

background.ts: 只接受插件弹窗发起的模型安装。从来源标签或本扩展侧栏按编号打开练习。分开提交批注和划线译文。在浏览器命令回调内打开 Chrome 侧栏。伴读抽屉和剪藏回执各自跟随原标签。分开处理剪藏写入和打开。
content.ts: 向后台传递已选正文和可确认的署名与首发时间。按来源页读取选文并定位已存划线。核对原标签和地址后启动语音。按站点和页面偏好挂载悬浮球。仅本页隐藏在刷新后失效。提取网页原文和视频上下文。为选区卡读取独立引擎。划线、伴读和剪藏回执跟随来源页。
yt-bootstrap.content.ts: 在播放器启动前向页面上下文加载字幕脚本。
popup/index.html: 工具栏挂载点。
popup/style.css: 声音设置使用折叠分组。排列首屏操作和折叠分组。
popup/main.ts: 展开本机语音时读取模型。文件转写使用独立扩展页。工具栏弹窗。首屏展示当前页操作。按需展开网页工具、翻译设置或视频字幕。网页工具提供悬浮球开关和站点恢复。按屏幕倍率显示品牌标识、连接状态和阅读设置。保留打开弹窗时的标签编号供伴读和剪藏使用。
sidepanel/index.html: Chrome 侧栏挂载点。
sidepanel/style.css: 侧栏固定视口高度。
sidepanel/main.ts: Chrome 侧边栏。核对活动标签与地址后恢复网页伴读会话。选文和原句定位限定在原标签。

[PROTOCOL]: Update this header on change, then check AGENTS.md
