# workflows/
> L2 | Parent: ../AGENTS.md

build-windows.yml: 独立布局任务在 Windows 原生窗口检查 250 点剪藏栏、往返拖宽和三项点击。单独上传暗色截图。用模拟工具检查安装包首启和重启。验证盘符、网络共享路径和书架拖入回读。对解压的 Sip.exe 发送 480 条 MCP 请求。并行检查源码、测试翻译和构建 Windows ZIP。用 Node 验证中文路径、参数与更新判定。检查 Codex 与 dsh 启动和重启时的控制台。检查任务复验 NSH 编译记录。用 WebView2 打印三页合成文章并复核录制、字幕烧录和可开关字幕。样张、视频与发布包隔离。解压 ZIP 启动 Sip.exe，验证剪藏与书签握手。打包命中后跳过大缓存。两项通过后复验 SHA-256 与 ZIP 并上传。
build-linux.yml: 无发布候选同次打包生成 AppImage。无 FUSE 启动并比对实际程序与压缩包后独立上传。验证书架拖入与回读。在独立 XDG 目录回收、核对并还原文章。运行本机 AI 离线测试。为 nsh check 恢复依赖缓存。原生程序按源码单独校验。构建 GTK 包并启动验证。仅有正式标签时上传到 Release。

copy-release-assets.yml: 检查任务来源和文件摘要。audit 只读。copy 只向指定草稿写入八个副本。含同次 Linux 构建的 AppImage 与校验文件。

两端只为 runner 分配 16 个代码生成单元。保留优化等级与符号剥离。
恢复程序后核对摘要。NSH 校验编译输入后再决定是否复用。
留空 release_tag 时，两端仅生成 CI 产物。main 上的任务可保存缓存。
candidate 指定统一版本与构建号。候选任务不进入写入 Release 的作业。
release.sh 已捆绑两端安装包时，发布事件跳过重复构建。
check-build-cache.py 记录编译库数量和构建耗时。

[PROTOCOL]: Update this header on change, then check AGENTS.md
