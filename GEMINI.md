# Sip (细品) - Native AI Information Learning Client (RSS + Video/Podcast + Ebooks + Transcription)
Native Shell (nsh 0.10) + TSX (Solid Signals) + Embedded WKWebView Book Engine (`foliate-js` + `pdfjs-dist` + `marked`) + Rust (`ext/sip-native` + `subcast-core`) + SQLite + Lucide (`nsh-icon-lucide`)

<directory>
.github/ - 协作模板与 Windows、Linux 构建工作流。Windows 解压并启动验证。候选任务只生成 CI 产物。可选工作流向草稿复制已验文件。release.sh 验包后统一发布。
docs/ - 发布与 Apple 公证手册（RELEASING.md）及 README 使用的界面截图和海报样张。
locales/ - NSH 编译简体中文、繁体中文、英文和日文词典。I18n.test.ts 核对键和参数。
licenses/ - 随源码分发的第三方许可。NOTICE.md 说明来源。
tests/ - Windows 原生窗口检查剪藏窄栏。覆盖收藏跨页查找、跨栏撤销和迟到响应。覆盖栏目往返、长文续读、写入失败与节目检索恢复。验证窄窗阅读、两千个订阅和跨来源搜索。覆盖长文双语、缺段重试、检索过期响应、批量操作失败与文章已读范围。本地订阅、播放器、大书架、随机漫步、选文工具与核心数据可靠性（退出刷盘串行、短文零阻塞、分页与短词召回）回归测试。使用独立合成数据。
design-previews/ - 本地设计样机及选型记录。客户端不打包样机。
assets/ - fonts/ 保存默认字体和三款离线字样。像素书友图集和橙色折带 S 图标。AppIcon.icon 保存原图与系统遮罩。app-icon.png 供 NSH 打包。sip-logo.png 供应用内显示。
book-engine/ - 构建 Joka 离线画布和海报样张。Offline esbuild bundler compiling Foliate.js, PDF.js (44 CMaps + WASM), Text-Book, and Kindle EPUB→AZW3 converter into `ext/sip-native/assets/book-engine/`
ext/subcast-core/ - 内嵌 OAR 本机客户端。Windows 创建进程时同时隐藏窗口并绑定作业。通过固定版本的 OAR 管理本机 CLI 进程和会话。三款官方 Index 翻译模型按输入限长分批，校验输出截断与行序。Vendored standalone media/podcast/YouTube/ASR/TTS/AI/vocab core crate (synced with SubCast v0.3.28 + QuickJS-ng/BgUtil PO-Token YouTube extraction, cloud+local shadowing, dynamic proxy refresh, and fast multi-engine free translation with Microsoft Edge / Google2 / Google / Yandex / DeepL Free + 5-min endpoint cooldowns, with `assets/logo.png` so Sip builds with zero sibling-repo dependencies)
ext/sip-cli/ - 独立原生 `sip` CLI 二进制 crate（headless 模式直连三库，零端口冲突）。优先并行拉取字幕/原文与已有精读/简介/讨论/划线，支持流式 AI 总结、检索、抓取、剪藏、问答、卡片、管道、自然语言极速路由（`sip do`）、stdio MCP 与全量 `/rpc`。随 `Sip.app/Contents/MacOS/sip-cli` 打包签名并软链到 `~/.local/bin/sip`。
ext/sip-native/ - 字幕面板可导入 SRT/VTT/LRC 字幕文件。今日细品、订阅和跨媒体推荐共用明确反馈。只在本机匹配阅读偏好。多看与少看按最后一次选择生效。macOS 快捷键读取鼠标位置。字体目录按固定版本下载并校验。导入与移除只操作书库副本。收藏按原文和单集是否仍可打开计数。保留原有音视频收藏。按稳定文档编号维护全文索引。音视频在分页前按分组筛选。区分后台预取和主动阅读。退订保留个人标注与原文。Native Rust backend engine (RSS/Atom/OPML, 5s-TTL dynamic proxy-aware `http_client`, WAL 读写分离与 FTS5 trigram 全文检索, Qiaomu RSS API with opt-in WeChat catalog & unified 5-modality subscription management, X/微博/Bluesky/即刻/知乎/Hacker News 双轨云端+本机引擎/RSSHub 可扩展社交连接器与统一三栏/卡片精读工作台 + Readwise X 高被引榜 + 原生 WebKit 一键登录 + X Cookie 中文搜人与书签原生直连同步 + 防盗链图片与 Range 视频代理, 跨模态学习统计与 AI 学习画像, Discovery catalog (2,010 blogs and newsletters, 184 podcasts and video channels), bundled subcast-core media/ASR/shadowing/AI bridge + optional on-demand Cohere Nano on Apple Silicon + macOS WKWebView / Windows WebView2 A4 PDF export, Markdown 文件夹订阅与可选写回、搜索、压缩 SQLite 词典 `assets/dict/en.sqlite.gz`、选文/漫步/段落批量双语翻译、卡片与海报渲染 + 微信读书逐书同步与本地书关联 + WebDAV 书籍双向云同步与按需下载 + Offline Web Archiver + Cross-Modal Hybrid Search/Ambient Connections + embedded sip-mcp Server, Ebook SQLite/Loopback HTTP Server/AI/Lookup/AnkiConnect/HackerBooks/Gutenberg/Qiaomu-Ebook/Calibre/Kindle/TTS) 讲解视频支持 macOS 原生分镜、WebKit 及 Windows WebView2 自由舞台。验收后交付 MP4 和发布资料。
src/ - 剪藏列表按可用宽度排列操作。文章、电子书和音视频可多选伴读问答，保存 Markdown 笔记。文章、精读、导读与电子书共用阅读进度显示。设置页提供滚动预览。剪藏提示按触发时的屏幕定位。阅读排版共用字体管理。区分常用项、导入副本和开源字体预览。收藏按文章和音视频分栏。侧栏显示两类合计，X 书签独立计数。栏目历史支持回到原搜索与阅读位置。文章和音视频可临时进入专注阅读。伴读栏支持左右换位和自选标签。窄窗按正文宽度收起导航。订阅列表按可视范围挂载。全局搜索可仅查本地，也可分批显示在线来源。列表、快捷键与预取共用筛选结果。Native TSX UI application (4 subdirectories: api/, store/, components/, utils/) with 5 four-character light/dark themes, adaptive media gallery, bookstore-style Discover, Spotlight Cmd+K search, 3-wave startup, delta AI streaming, Magpie/keyless AI readiness, multi-engine free translation selector, Walk/Article bilingualOrder (`orig-first` / `zh-first`), live bilingual subtitle color/scene stage & balanced CJK word-timed overlays, cloud+local shadowing coaching bar, native A4 PDF export, 5-tap Labs unlock, on-demand font caching, Windows native titleBar & OTA guard, and configurable sidebar visibility toggles
scripts/ - release.sh 将目标版本传给 MCP、诊断和命令行。prepare.sh 核验内嵌 subcast-core 与压缩词典并补齐示例书目。pack-hackerbooks.py 从站点数据生成精简离线书目。pack-dict.py 编译只读词典索引。Local launch helper (`dev.sh`) and GitHub Releases dual-track OTA/diff-patch release script (`release.sh`)
</directory>

<config>
.gitattributes - 保留离线阅读脚本内嵌数据。固定核验资源的换行符。
README.md - 双语使用指南、字体预览与移除、阅读快捷键、本地检索范围与首次构建入口。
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
App.tsx - 挂载主窗口与 SipShell。macOS 关窗时隐藏窗口，Dock 重开时聚焦原窗口。显示器短暂断开恢复后放回原窗口位置。
App.test.tsx - 验证播客下方字幕与视频开关隔离。验证 macOS 关窗与重开、全部音视频、启动直达阅读、字标、手动指南和弹层操作。Headless NSH UI verification tests
</config>

<delivery>
每次功能开发或修复完成并通过 `nsh check && SIP_DATA_DIR="$(mktemp -d)" SUBCAST_DATA_DIR="$(mktemp -d)" nsh test` 后，统一执行 **`./scripts/install-local.sh`**（凡涉及 `ext/` Rust 改动时附带 `--verify-symbol <新增路由或字段名>`），由脚本自动清理陈旧 `target/runner/nsh-app-*-macos-app`（防止 NSH `.built` 缓存误复用旧二进制导致前端新/内核旧）、执行 Release 打包、校验 `.app/Contents/MacOS/Sip` 与最新 runner 的 SHA-256 完全一致、覆盖安装到 `/Applications/Sip.app`、刷新 LaunchServices 并自动启动供用户直接测试，禁止手敲裸 `nsh package` + `ditto`；Windows 桌面端由 `.github/workflows/build-windows.yml` 在 `windows-latest` 上自动构建。对外发版（`ota`/`app` × `stable`/`beta`）前**必须先阅读 `docs/RELEASING.md`**，一律通过 `scripts/release.sh` 执行（内含 OTA 原生改动护栏、双 target 目录防污染校验与发版后线上 HTTP 200/字节数自动验真），严禁手动拼装 `gh release`。
</delivery>

[PROTOCOL]: Update this header on change, then check AGENTS.md
