# extensions/sip-extension/
> L2 | Parent: ../AGENTS.md

README.md: 构建和安装双端扩展，说明悬浮球的开启和恢复、听写权限、按键、按划线出题、剪藏与跨书库复习。
package.json: 声明扩展版本以及 Chrome、Safari 和 Node 测试入口。
package-lock.json: 锁定 npm ci 的依赖版本和完整性摘要。
tsconfig.json: 继承 WXT 类型，允许运行时导入 TypeScript 测试依赖。
wxt.config.ts: 按浏览器声明权限和命令。只在 Chrome 声明侧边栏。
src/entrypoints/: [浏览器入口](src/entrypoints/AGENTS.md)。连接网页、工具栏、原生侧边栏和后台。
src/lib/: [扩展业务模块](src/lib/AGENTS.md)。负责正文、学习交互和本机桥接。
public/icon/: 为浏览器提供 16 到 128 像素的折带 S。
scripts/icons.mjs: 从 src/lib/sipMark.ts 导出图标。只在更新图标时需要 librsvg。
public/yt-hook.js: 从网页播放器向隔离内容脚本转发字幕数据。
scripts/check-manifest.mjs: 核对浏览器和 Safari 宿主的 manifest、工具栏倍率和 PNG 实际尺寸。
scripts/package-chrome.mjs: 按固定顺序和时间戳打包 Chrome ZIP。
scripts/package-safari.sh: 构建 Safari 宿主，比对 WXT 产物与内嵌资源。显式选项启用公证或安装。
scripts/sip-ext-app.entitlements: Safari 宿主签名权限。
scripts/sip-ext-appex.entitlements: Safari 扩展签名权限。
safari-app/: [原生宿主](safari-app/AGENTS.md)。 Safari 宿主和扩展的 Xcode 工程。扩展按相对路径读取 WXT 产物。
tests/study_e2e.py: 使用隔离的桌面进程与回环模型夹具，实测原句讲解、对读、临时选文、后台唤醒及指定练习回执。
tests/voice.node.ts: 核对采样端序、分段、回环地址与下载权限。
tests/local_voice_e2e.py: 通过模拟任务验证无字幕启动、失败重试、取消和时间轴回填。
tests/core.node.ts: 覆盖新装和升级的悬浮球偏好、连接码、翻译、字幕、划词和域名规则。
tests/clip-benchmark/: [网页快照与剪藏回放](tests/clip-benchmark/AGENTS.md)。独立安装评测依赖。
tests/passage.node.ts: 核对署名、正文、公式去重和整页裸代码。验证重复引文定位、路径大小写、保留原文链接和正文清理。
tests/companion_voice_e2e.py: 使用临时 Chromium 和模拟识别服务。核对选区替换、取消、切页、权限与手动提问。
tests/companion.node.ts: 驱动侧栏和伴读按钮。验证对读与单句上下文隔离。核对抽屉的封闭影子树。验证跨页草稿、迟到应答、重试和笔记回链。
tests/highlightPractice.node.ts: 校验来源标签、练习回执编号、旧版响应与多标签先后点击。
tests/clipReceipt.node.ts: 验证新旧握手与连接失败。验证并发剪藏、原页重试和按已有编号打开。
tests/companionShortcut.node.ts: 验证侧栏在命令回调内接收标签。覆盖 Safari 抽屉和失效标签。
tests/icons_e2e.py: 从 Chromium 的扩展详情和弹窗检查图源。验证首屏操作、偏好折叠、默认隐藏、三种隐藏范围、站点恢复和写入失败重试。覆盖五档缩放、图标拖动、焦点和小窗边界。
tests/command_shortcuts_macos.py: 只向临时 Chromium 发送原生按键。核对伴读侧栏、原页回退与剪藏回执。
tests/selection_keyboard_e2e.py: 用窄窗核验选文键盘焦点、批注草稿与滚动。
tests/selection_practice_e2e.py: 在隔离 Chromium 核对原句与译文划线、重开与改译、草稿、旧版和返回原卡再练。
tests/selection_recovery_e2e.py: 提供指定练习与翻译夹具。验证翻译断网和重连、补译、过期写入和窄窗草稿。
tests/selectionEngine.node.ts: 验证对比来源、选用译文、异步偏好写入与恢复。
tests/selection_engine_e2e.py: 展开翻译设置。验证换译不重查、不改默认，并覆盖设置恢复和写入失败。
tests/desktop_e2e.py: 回放 22 页并记录点击到回执的时间。验证扩展向桌面交付已选正文。MV3 轻按 Shift 后对比、采用和手改译文。保存、改译和剪藏后练习同一句。Rust 复核同一划线、练习提示和阅读位置。
tests/reading_e2e.py: 隔离 Chromium 运行真实 MV3。样文显式开启悬浮球。复核划线批注和译文摘录。

[PROTOCOL]: Update this header on change, then check AGENTS.md
