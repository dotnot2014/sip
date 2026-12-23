# scripts/
> L2 | Parent: ../AGENTS.md

prepare.sh: 核验内嵌 SubCast 与压缩词典资产，缺少书目时生成示例。核验资产清单和可重建的示例。
assets-manifest.py: 生成与核对资源摘要。`--verify` 默认严格匹配正式快照。仅源码准备允许 `--allow-sample`。
sample-books.json: 仅提供六条书目与统计值。不含书评与封面。
dev.sh: 使用指定 Rust 工具链运行本地应用。
install-local.sh: 本机安装先清理旧缓存。打包后核对两个目录中最新 runner 的摘要和 `--verify-symbol`。嵌入 CLI 后再签名。覆盖安装前后复验签名和两个程序的摘要。刷新 `~/.local/bin/sip` 与启动服务。
agent-startup-probe.rs: Windows CI 使用隔离程序记录助手是否被启动。只记动作类别和控制台状态。
check-mcp.py: 从应用清单核对 MCP 初始化返回的版本。用隔离资料目录验证 480 次本机 MCP POST。覆盖长短连接、分段、分块、读写令牌和未鉴权请求。
prepare-linux-appimage.sh: 核对固定打包工具与运行时的公开摘要。为 NSH 提供工具包装器。
verify-linux-appimage.py: 启动最终 AppImage。核对实际程序、清单、TSX 包与两项本机握手。等程序和启动器依次退出。
check-build-cache.py: 从原生源码、配置和工具链计算缓存键。对比 NSH 构建记录与程序摘要。记录 Cargo 库复用量。
check-video-pair.py: 运行 `python3 scripts/check-video-pair.py A.mp4 B.mp4`。用 FFmpeg 核对时钟与音频。列出低变化区间供复看。固定配音重绘时加 `--locked`。
test-video-pair.py: 用合成片检验时基换算、缺声与变调。验证静帧只产生复看建议。
release_api.py: 统一包名和只读查询。核对 AppImage 线上大小与校验原文。并发核对线上文件大小及清单、签名原文。
desktop_release.py: 统一三个平台的版本数据。本机与云端按同次 Linux 验收采集压缩包与独立 AppImage。本机以 GitHub 摘要复核原始 ZIP。按提交、版本和构建号派发并复用 CI 任务。Windows 检查时只临时下载。成功后复核任务次数和产物编号。仅将核验后的安装包与校验文件送入发布目录。
release_transfer.py: 云端复验并复制安装包、校验文件和镜像别名。本机先传镜像和大文件。按本地记录核对草稿和续传。仅本机公开。
test-agent-shutdown.py: 通过 NSH 无界面测试运行真实 App 入口，验证退出时在途的模型查询、临时文件和子进程均已清理。
test-release-transfer.py: 模拟草稿上传。验证 AppImage 云端复验、上传顺序与旧草稿续传。覆盖远端半成品、目标变化、续传拒绝和清单顺序。
test-appimage-release.py: 模拟 AppImage 候选、摘要、作业运行次数及线上响应。覆盖缓存损坏、链接替换与临时目录隔离。
test-desktop-release.py: 用微型 ZIP 和 tar.gz 验证候选包。覆盖临时包隔离、原生缓存损坏、公证失败、源码漂移、失败中断、缓存续跑与版本不符。
test-sync-release.py: 检查仓库 README 只含一组 AppImage 标记。覆盖完整版、热更新、缺件与中英文 AppImage 校验。测试清单原文、线上大小、完整包、热更新、查询重试、分批上传、超时和新版本抢先发布。
sync-release.py: 从完整正式版读取 AppImage。校验文件与安装包匹配时更新官网和 README。校验各平台 GitHub 产物。仅对短暂读取错误重试。SIP_WAIT_FOR_DESKTOP=1 时等齐安装包与校验文件。并发校验官网五个入口，再提交 README。
notarized_cache.py: 核对应用签名摘要、归档和镜像。复验票据与镜像内应用后恢复双架构产物。
manifest-cache.mjs: 复验 NSH 清单和热更新签名。比对代码、说明、归档与差分基准。只移交同一快照。
release.sh: 清单支持简中、繁中、英文和日文说明。全平台正式发布附带已验证的 AppImage。向 Rust 构建传递目标应用版本。全平台模式并行构建三端。Mac 串行编译并签名两种架构。并行公证、制镜与生成差分。全部通过后移交清单。--prepare 只准备候选包。--resume-draft 仅续传原草稿。并发校验线上下载。演练用临时 nsh.json 核对目标版本。按暂存目录大小加 128 MiB 生成 HFS+ 镜像。双轨双频道发版脚本（`ota`/`app` × `stable`/`beta`）：`ota` 模式内置 `git diff` 原生层改动护栏（`--force-ota` 可覆写）；`app` 模式生成剥离本地符号 (`strip -x`)、Developer ID 签名并经 Apple notarization 公证装订的双架构应用与 DMG、zstd 差分补丁、多语言 `--notes-en`/`--notes-zh-tw`、签名 `latest.json(.sig)`，上传后自动执行线上 HTTP 200 与 `content-length` 逐字节验真，正式版完成后同步官网与 README。仅发布时执行。
pack-hackerbooks.py: `--verify-sample` 在内存重建六本示例，不写文件。将站点数据转换为内置快照（支持 `--slim` / `--slim-existing` 仅保留全量目录与榜单，封面与单本详情首次浏览按需缓存）。更新时运行 python3 scripts/pack-hackerbooks.py ../hackerbook/site。
pack-dict.py: 将 `en.json` 编译为 `WITHOUT ROWID` 只读 SQLite 索引并 gzip 压缩为 `en.sqlite.gz`。
check-sip-guards.mjs: 自动化工程与设计守卫脚本（校验设置搜索索引全覆盖、禁用 AI 星星图标、禁用左竖线装饰、禁用原生弹窗、最小字号下限、`font-mono`/`tabular-nums` 分离，以及 Rust/TS `SipSettings` 字段漂移守卫）。

公开构建使用 --sample。完整快照留在本机。完整快照来源为 Hacker Books 站点 2026-11-02 数据。包括 15,362 本书与 13,591 张封面。更新后校验源数据总数，并更新 hackerbooks.rs 的快照测试。

[PROTOCOL]: Update this header on change, then check AGENTS.md
