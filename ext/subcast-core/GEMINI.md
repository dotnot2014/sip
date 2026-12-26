# ext/subcast-core/
> L2 | Parent: ../../AGENTS.md

Member list
Cargo.toml: Independent core crate (`subcast-core` 0.3.3) vendored from SubCast commit `0622138` so Sip compiles standalone without external sibling repositories. 本机助手依赖内嵌 OAR 的 `local` 与 `text`。
vendor/oar/: 向 Codex、Claude 与声明支持图片的 ACP 发送附件。内嵌本机客户端。Windows 把隐藏窗口与作业挂起标志一起传给 process-wrap。
assets/logo.png: Bundled PNG watermark used by `src/render.rs` when rendering media cards.
src/feeds.rs: 解析公开频道和节目。仅在解析失败后移除完整订阅尾部的网页。为文章源提供同一规则。
src/picks.rs: 为探索发现、推荐与命令行提供内置音视频目录。按主题或标题定位订阅。
src/picks.json: 保存节目的固定编号、来源、封面、语种和专题标签。中文节目使用中文播客标签。BestBlogs 补录项使用经预览的订阅地址。
src/speech.rs: 系统朗读取本机音色。Windows 只显示启用的 SAPI 音色。旧音色缺失时按文本语言选择。
src/lib.rs: 向宿主暴露录音、模型和转写能力。
src/microphone.rs: CPAL 独占默认输入设备。跟读保留最近 30 秒。语音输入保留前 120 秒，失焦或心跳停顿后关麦。
src/shadow.rs: 跟读和语音输入共用引擎。分段拼接保留中日文间距。语音输入禁止自行切换云服务。临时音频随任务销毁。
src/asr.rs: macOS 启动扫描避开受保护目录与指向应用容器的软链接。提供下载器环境、音频下载与本地语音识别。
src/video_download.rs: 选择有上限的 MP4。合计分轨实收字节。区分传输、合并和保存。
src/agents.rs: Claude 进程只接收一轮请求。调用方负责提供历史。将 JPEG 交给本次原生会话。调试版支持 SUBCAST_TEST_AGENT_DIR 限定测试工具目录。分离安装路径枚举与主动版本探测。用 OAR 的安装和登录信息补全 Sip 的代理目录。保留用户路径、系统代理、并发设置和中文提示。桌面端和命令行通过 OAR 探测登录状态、查询模型、复用进程、流式问答和退出清理。Codex 生图使用独立进程。
src/agent_updates.rs: OAR 根据可执行文件来源和版本给出更新方案。Sip 负责请求与缓存、可写检查、手动升级提示和版本复核。
tests/windows_agent.rs: 验证 Claude 后台发现无调用、主动版本和登录查询无可见终端。启动中文目录中的模拟 npm 工具。核对搜索、指定路径和参数。用真实 Node 验证 Codex 和 dsh 的预热与重启无可见控制台。
tests/agent_transport.rs、tests/fixtures/agent.py: 在启动时检查 Claude 提示词与权限。核对逐轮清理。用合成 CLI 验证三类协议的图片内容、全部代理入口、权限、预热、排队、换路径、异常退出、生图隔离和宿主退出时在途任务的清理。
src/ai.rs: 生成播客导读、问答和译文。按模型限制字幕批次并保留原编号。
src/db.rs: 以临时视图读取收藏记录并按单集去重。退订保留收藏单集和频道快照。收藏记录不可读时跳过单集清理。
src/settings.rs: 为桌面端和命令行解析模型、语音和插图风格的默认设置。
src/vocab.rs: 合并跨来源原句与时间点。复用生词本的复习与导出。
src/ops.rs: 问答沿用取图阶段的取消标记。transcribe_private 禁用共享字幕读写与云端识别。桌面端和命令行共用媒体操作。在同一写事务内核验单集、更新收藏与同步记录。
src/translate.rs: 调度免费翻译。向调用方返回成功的引擎。按直连或中转的长度限制拆分长句。
src/translate_bilibili.rs: 对齐官方翻译结果。免费入口校验 JSON，2B 模型校验逐行编号。
src/translation_parts.rs: 沿句界切分长文本。按条数和字符数组批，译文齐全后还原行序。
src/llm.rs: 为 Chat、Responses 和 Anthropic 编码本轮图片。只限制官方三款 Index 翻译模型的输出。重试遵守同一上限，截断时返回错误。
src/: Full Rust core modules (`agents`, `ctx`, `db`, `ai`, `asr`, `cloud`, `edge_tts`, `local_tts`, `llm`, `media`, `net`, `ops`, `picks`, `render`, `settings`, `shadow`, `subs`, `sync`, `video_download`, `videoclip`, `vocab`, `youtube`, `yt_tools`) backing Sip's podcast/YouTube playback (with QuickJS-ng & Rust BgUtil PO-Token fallback), local CLI Agent ACP/RPC warm pool & ready-default provider fallback, transcripts, cloud/local shadowing scoring, AI workflows, ASR/TTS, dynamic system proxy refresh, and offline dictionary.

[PROTOCOL]: Update this header on change, then check AGENTS.md
