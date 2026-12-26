# Sip (细品) - Native AI Information Learning Client (RSS + Video/Podcast + Ebooks + Transcription)
Native Shell (nsh 0.11.1) + TSX (Solid Signals) + Embedded WKWebView Book Engine (`foliate-js` + `pdfjs-dist` + `marked`) + Rust (`ext/sip-native` + `subcast-core`) + SQLite + Lucide (`nsh-icon-lucide`)

<directory>
.github/ - Windows 在原生窗口检查图标切换、草稿恢复、四语放大剪藏栏、听写按钮、同主题续读、重复引文定位与助理窄窗。所有者推送 main 后并行派发 Windows 和 Linux 构建。回执绑定触发提交。Windows 解压并启动验证。候选任务只生成 CI 产物。本机验收后委托云端复制八件草稿附件。仅 release.sh 复验并统一公开。
docs/ - ASSISTANT-CONTEXT.md 说明会话、记忆和图片的边界。提供外部书库插件接入指南。发布与 Apple 公证手册（RELEASING.md）、SQLite 性能基线（perf/baseline.md）及 README 使用的界面截图和海报样张。
postmortem/ - 编号事故复盘与红线索引（PM-001–006），排查或改动回环 HTTP、流式对话状态、FTS5、NSH 缓存、学习助理连续性或跨平台应用图标留白前先行查阅。
locales/ - NSH 编译简体中文、繁体中文、英文和日文词典。I18n.test.ts 核对键和参数。
licenses/ - 随源码分发的第三方许可。NOTICE.md 说明来源。
tests/ - 验证两万条划线、两千个分组与乱序回执。核对新书标记、续读卡片与书源入口。用合成语音回执验证听写和草稿隔离。验证会话草稿、图标切换与解锁。验证四语短答与原段回跳。以合成书库验证偏好重排、填空核对和重复引文定位。Windows 原生窗口检查剪藏窄栏。覆盖收藏跨页查找、跨栏撤销和迟到响应。覆盖栏目往返、长文续读、写入失败与节目检索恢复。验证窄窗阅读、两千个订阅和跨来源搜索。覆盖长文双语、缺段重试、检索过期响应、批量操作失败与文章已读范围。本地订阅、播放器、大书架、随机漫步、选文工具与核心数据可靠性（退出刷盘串行、短文零阻塞、分页与短词召回）回归测试。使用独立合成数据。
design-previews/ - 本地设计样机及选型记录。客户端不打包样机。
assets/ - assistant-avatars/ 提供可切换的助理头像。fonts/ 保存默认字体和三款离线字样。像素书友图集和鲜橘歪头猫。app-icons/ 提供五款可选图标。AppIcon.icon 保存原图与系统遮罩。app-icon.png 供 macOS 打包（保留 824/1024 透明边距）。app-icon-desktop.png 供 Windows/Linux 打包（1024 满画布圆角）。sip-logo.png 供应用内显示。
book-engine/ - 离线渲染公式、定位图表引用和绘制 PDF 批注。构建 Joka 离线画布和海报样张。Offline esbuild bundler compiling Foliate.js, PDF.js (44 CMaps + WASM), Text-Book, and Kindle EPUB→AZW3 converter into `ext/sip-native/assets/book-engine/`
extensions/ - Chrome 首装引导固定橙底歪头猫。支持独立阅读、云端朗读、流式伴读与双语字幕。扩展经握手交付已圈定的网页正文。独立评测对照最终 Markdown。Sip 扩展 0.4.1 的侧栏和网页抽屉共用选文讲解、划线对读、听写预览与本机语音。工具栏按倍率提供歪头猫。两版译文可切换。手动改译和批注独立保存。共用网页双语、批注、伴读与剪藏。划词引擎可单独设置或跟随网页。Chrome 使用 MV3 侧栏。Safari 使用 MV2 和自适应弹窗。独立伴读窗跟随来源窗口。宿主沿用 macOS 图标。安装引导沿用工具栏歪头猫。
ext/subcast-core/ - picks.json 保存可选播客和视频的订阅地址。Claude 进程按轮隔离。云端和本机协议只给本轮问题附图。跟读和助手听写互斥采集。听写只使用本机模型或指定的云服务。内嵌 OAR 本机客户端。Windows 创建进程时同时隐藏窗口并绑定作业。通过固定版本的 OAR 管理本机 CLI 进程和会话。三款官方 Index 翻译模型按输入限长分批，校验输出截断与行序。Vendored standalone media/podcast/YouTube/ASR/TTS/AI/vocab core crate (synced with SubCast v0.3.28 + QuickJS-ng/BgUtil PO-Token YouTube extraction, cloud+local shadowing, dynamic proxy refresh, and fast multi-engine free translation with Microsoft Edge / Google2 / Google / Yandex / DeepL Free + 5-min endpoint cooldowns, with `assets/logo.png` so Sip builds with zero sibling-repo dependencies)
ext/sip-cli/ - 独立原生 `sip` CLI 二进制 crate（headless 模式直连三库，零端口冲突）。优先并行拉取字幕/原文与已有精读/简介/讨论/划线，支持流式 AI 总结、检索、抓取、剪藏、问答、卡片、管道、自然语言极速路由（`sip do`）、stdio MCP 与全量 `/rpc`。随 `Sip.app/Contents/MacOS/sip-cli` 打包签名并软链到 `~/.local/bin/sip`。
ext/sip-native/ - 字幕面板可导入 SRT/VTT/LRC 字幕文件。首次启动后统计图标进度。macOS 恢复运行时 Dock 图标。学习助理在本机抽取会话摘要。跨会话引用回查问答。macOS 利用系统句向量辅助排序。记忆纠错核对旧版本。助理从当前会话读取问答与摘录。偏好和学习资料跨会话共享。首次授权等待窗口回到前台再录音。支持 OPDS 与外部书库插件。按书保存术语和批注。支持 Kindle 邮箱及微信读书传书。新增 `origin_guard.rs`（`origin_guard_cases.json` 共享用例，守卫 `mcp_http.rs` 与 `book_server.rs` 的 Host/Origin/Sec-Fetch-Site）、`rearview.rs`（封闭词表与零上传匿名足迹账本，接入 Sip Doctor）及 `perf_baseline.rs`（`EXPLAIN QUERY PLAN` 与延迟基线）。自定义书源按同源隔离登录凭据。PDF 封面跳过空白页。已选正文只清理和转换。旧版剪藏继续提取整页。文章伴读按原文顺序读取配图。Pinterest 登录后从个人页读取画板候选。桌面端仅订阅选中的公开源。独立窗口保留个人会话。本机配对支持语音识别、朗读和取消。书架导入 DOCX、ODT 和 RTF。macOS 可识别扫描页。九位助理按需找回跨月问答和学习记录。短聊与选读共用提醒额度。短聊保留可回查的资料和字幕起点。仅桌面输入框能启动听写。录音编号隔离取消和转写。学习助理从阅读、词条和划线选材。主动与限时选读按正文和原句反馈重排。导读和对读按原句和问题生成短答。逐篇核实答题时的前后文。同一轮重试复用已保存的回答。订阅与剪藏保留正文视频、封面和清晰图源。剪藏的 Markdown 文件保留原句、批注和译文。浏览器与桌面通过协议 4 共享原文和阅读位置。highlightTranslation 支持按旧值核对译文。今日细品、订阅和跨媒体推荐共用明确反馈。只在本机匹配阅读偏好。多看与少看按最后一次选择生效。macOS 快捷键读取鼠标位置。字体目录按固定版本下载并校验。导入与移除只操作书库副本。收藏按原文和单集是否仍可打开计数。保留原有音视频收藏。按稳定文档编号维护全文索引。音视频在分页前按分组筛选。区分后台预取和主动阅读。退订保留个人标注与原文。Native Rust backend engine (RSS/Atom/OPML, 5s-TTL dynamic proxy-aware `http_client`, WAL 读写分离与 FTS5 trigram 全文检索, Qiaomu RSS API with opt-in WeChat catalog & unified 5-modality subscription management, X/微博/Bluesky/即刻/知乎/Hacker News 双轨云端+本机引擎/RSSHub 可扩展社交连接器与统一三栏/卡片精读工作台 + Readwise X 高被引榜 + 原生 WebKit 一键登录 + X Cookie 中文搜人与书签原生直连同步 + 防盗链图片与 Range 视频代理, 跨模态学习统计与 AI 学习画像, 可选来源目录（博客与通讯、公众号、播客与视频）。扩充目录不写入用户订阅, bundled subcast-core media/ASR/shadowing/AI bridge + optional on-demand Cohere Nano on Apple Silicon and Windows x64 (Vulkan/CPU) and Windows x64 (Vulkan/CPU) + macOS WKWebView / Windows WebView2 A4 PDF export, Markdown 文件夹订阅与可选写回、搜索、压缩 SQLite 词典 `assets/dict/en.sqlite.gz`、选文/漫步/段落批量双语翻译、卡片与海报渲染 + 微信读书逐书同步与本地书关联 + WebDAV 书籍双向云同步与按需下载 + Offline Web Archiver + Cross-Modal Hybrid Search/Ambient Connections + embedded sip-mcp Server, Ebook SQLite/Loopback HTTP Server/AI/Lookup/AnkiConnect/HackerBooks/Gutenberg/Qiaomu-Ebook/Calibre/Kindle/TTS) 讲解视频支持 macOS 原生分镜、WebKit 及 Windows WebView2 自由舞台。验收后交付 MP4 和发布资料。
src/ - 活动、图表、灯箱、社交登录首次使用时挂载。收藏按回执播放。回到原段时标记页边。侧栏和探索目录共用订阅数据。文章、书籍和字幕按来源取划线。专注切换与浮层响应减少动态效果。外观设置展示六款图标。解锁时可直接换上。侧栏接收订阅文件。助理可搜索旧问答、展开记忆来源和逐条纠正。对话图片共用可拖动的灯箱与下载菜单。助理顶栏新建或恢复对话。绘图追问使用选文或本轮回答。PDF 工具栏切换框选、手写与文字。Pinterest 原生搜索作者、图片和画板。书架按宽度显示最多三本在读书。自定义网络书源由实验开关控制。文章伴读可将当前读图方案交给生图模型。探索发现和账号设置直达 Pinterest 精选图库。可按图片、作者或画板搜索。用户勾选画板后可批量订阅。选文工具栏保留划线颜色和线型。悬浮播放器跨栏目控制朗读。窄栏对话按行展示表格。助理、练习题和伴读共用语音输入。题卡跟在请求时的最后一条消息后。角色保留独立的回复偏好。学习助理从真实阅读记录选材。点多看后从原卡打开同主题的另一篇文章。对读时两段原文都可回跳。短答可回到提问时的原段。限时选读和原文对照无需模型。浏览器、知识本与助理共用原文定位。正文和灯箱共用大图。剪藏列表按可用宽度排列操作。文章、电子书和音视频可多选伴读问答，保存 Markdown 笔记。文章、精读、导读与电子书共用阅读进度显示。设置页提供滚动预览。剪藏提示按触发时的屏幕定位。阅读排版共用字体管理。区分常用项、导入副本和开源字体预览。收藏按文章和音视频分栏。侧栏显示两类合计，X 书签独立计数。栏目历史支持回到原搜索与阅读位置。文章和音视频可临时进入专注阅读。伴读栏支持左右换位和自选标签。窄窗按正文宽度收起导航。订阅列表按可视范围挂载。全局搜索可仅查本地，也可分批显示在线来源。列表、快捷键与预取共用筛选结果。Native TSX UI application (4 subdirectories: api/, store/, components/, utils/) with 5 four-character light/dark themes, adaptive media gallery, bookstore-style Discover, Spotlight Cmd+K search, 3-wave startup, delta AI streaming, Magpie/keyless AI readiness, multi-engine free translation selector, Walk/Article bilingualOrder (`orig-first` / `zh-first`), live bilingual subtitle color/scene stage & balanced CJK word-timed overlays, cloud+local shadowing coaching bar, native A4 PDF export, 5-tap Labs unlock, on-demand font caching, Windows native titleBar & OTA guard, and configurable sidebar visibility toggles
scripts/ - 新增 `perf-baseline.sh` 输出并更新 `docs/perf/baseline.md` SQLite 基线。macos_sign.py 写入四语麦克风说明。只有主程序签入音频输入权限。ci_runner.py 隔离本机测试与候选编译。ci_candidate.py 汇合三端验收。ci_draft.py 只复用已登记的草稿。release.sh 将目标版本传给 MCP、诊断和命令行。prepare.sh 核验内嵌 subcast-core 与压缩词典并补齐示例书目。pack-hackerbooks.py 从站点数据生成精简离线书目。pack-dict.py 编译只读词典索引。Local launch helper (`dev.sh`) and GitHub Releases dual-track OTA/diff-patch release script (`release.sh`)
</directory>

<config>
.gitattributes - 保留离线阅读脚本内嵌数据。固定核验资源的换行符。
README.md - 按需订阅指引、关注和赞赏码、致谢、双语使用指南、字体预览与移除、阅读快捷键、本地检索范围与首次构建入口。
scripts/desktop_release.py - 按提交与构建号复用桌面候选包。release.sh 支持 --prepare。复验公证包和签名清单后再发布。
scripts/release_transfer.py - 全平台草稿按摘要复核。只补传缺件。公开权留在本机 release.sh。
scripts/sync-release.py - 正式发布后同步官网与 README。兼容先发 Mac 再补齐桌面包的版本。
LICENSE - Sip 自有代码使用 AGPL-3.0-only。
NOTICE.md - 外部组件、字体、书籍和数据来源。
CONTRIBUTING.md - 复现开发环境和离线引擎构建。
SECURITY.md - 私密反馈、令牌、存储与社区上传边界。
CODE_OF_CONDUCT.md - 社区参与和反馈约定。
DESIGN.md - 空状态插画、书架布局、随机漫步、排版与动效约定。
nsh.json - NSH app identity (Sip · 细品 / ai.qiaomu.sip), desktop window config, GitHub Releases dual-track OTA updater config (`joeseesun/sip`), and nshm dependencies
tsconfig.json - 继承 .nsh/tsconfig.json。排除 Cargo 产物与 CMake 依赖文件。
App.tsx - 显示器短暂断开恢复后放回原窗口位置。启动后恢复上次选择的图标。挂载主窗口与 SipShell。macOS 关窗时隐藏窗口，Dock 重开时聚焦原窗口。
App.test.tsx - 核对任意助理的切换入口和会话区。核对乔木剪藏商店与连接码入口。验证播客下方字幕与视频开关隔离。验证 macOS 关窗与重开、全部音视频、启动直达阅读、字标、手动指南和弹层操作。Headless NSH UI verification tests
</config>

<delivery>
本地 `main` 只做 `origin/main` 镜像：开工前先执行 `git fetch origin && git checkout main && git pull --ff-only origin main`，再切功能分支开发；若发现本地 `main` 落后、分叉或有未提交改动，先建 `backup/<date>` 快照备份再重置对齐 `origin/main`，禁止在脏 `main` 上继续叠改。
主干 CI 自动并行测试、备包和预传未公开草稿。它不改正式版本，不替换日用应用。下个补丁版本的三到五项说明随功能提交。同步更新 src/utils/whatsNew.ts 和四语词典。全平台正式发版前先读 docs/RELEASING.md，再执行 `sip-ci status`。只有用户明确要求公开、当前 main 对应 ready 时才执行 `sip-ci publish <完整主干提交>`。该命令调用 release.sh 复验并发布。用 `sip-ci verify <完整主干提交>` 只读复验。已有预传草稿时禁止另建同版 Release。
每次功能开发或修复完成并通过 `nsh check && SIP_DATA_DIR="$(mktemp -d)" SUBCAST_DATA_DIR="$(mktemp -d)" nsh test` 后，统一执行 **`./scripts/install-local.sh`**（凡涉及 `ext/` Rust 改动时附带 `--verify-symbol <新增路由或字段名>`），由脚本自动清理陈旧 `target/runner/nsh-app-*-macos-app`（防止 NSH `.built` 缓存误复用旧二进制导致前端新/内核旧）、执行 Release 打包、校验 `.app/Contents/MacOS/Sip` 与最新 runner 的 SHA-256 完全一致、覆盖安装到 `/Applications/Sip.app`、刷新 LaunchServices 并自动启动供用户直接测试，禁止手敲裸 `nsh package` + `ditto`；Windows 桌面端由 `.github/workflows/build-windows.yml` 在 `windows-latest` 上自动构建。对外发版（`ota`/`app` × `stable`/`beta`）前**必须先阅读 `docs/RELEASING.md`**，一律通过 `scripts/release.sh` 执行（内含 OTA 原生改动护栏、双 target 目录防污染校验与发版后线上 HTTP 200/字节数自动验真），严禁手动拼装 `gh release`。
</delivery>

[PROTOCOL]: Update this header on change, then check AGENTS.md
