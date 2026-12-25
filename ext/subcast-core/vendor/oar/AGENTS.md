# vendor/oar/
> L2 | Parent: ../../AGENTS.md

来源为 [OAR b031cf7](https://github.com/botiverse/oar-rs/tree/b031cf7fa07dbc8342b21dfe6f4a868e39ec7970) 的本机客户端。
保留上游源码和许可。保留清单和进程兼容修改。问答客户端增加本轮图片输入。
上游修复后，先验证窗口与进程退出，再恢复固定 Git 依赖。

- Cargo.toml 仅启用 local 与 text。额外启用 process-wrap 的 creation-flags。
- LICENSE 与 NOTICE 保留 Apache 2.0 许可与原作者声明。
- src/lib.rs 提供本机代理与文本协议接口。
- src/contracts.rs 定义请求与事件的公共数据。
- src/error.rs 和 src/account/providers/errors.rs 定义错误与诊断。
- src/redaction.rs 隐去诊断中的敏感信息。
- src/executable.rs 解析本机程序路径。
- src/local/mod.rs 导出本机客户端入口。
- src/local/discovery.rs 查询安装状态与登录状态。
- src/local/image.rs 启动独立的 Codex 生图会话。
- src/local/maintenance.rs 判断更新来源与升级命令。
- src/local/models.rs 查询可用模型。
- src/local/pool.rs 和 src/local/worker.rs 分配与回收进程。worker 将本轮图片交给指定客户端。
- src/local/profiles.rs 和 src/local/setup.rs 定义启动参数与配置说明。
- src/process.rs 把隐藏窗口选项传给作业对象。
- src/process/windows_job.rs 用 CreationFlags 保留隐藏窗口标志。JobObject 同步添加挂起标志。
- src/process/windows_shim.rs 解析 Windows 命令脚本的目标程序。
- src/process/capture.rs 限制命令输出与等待时长。
- src/process/guardian.rs 与 guardian.sh 在 Unix 宿主退出时清理进程组。
- src/process/snapshot.rs 与 snapshot/family.rs 记录进程树。
- src/runtimes/fields.rs 和 wire.rs 校验字段并收发协议事件。
- src/runtimes/text/mod.rs 建立受限文本会话。
- src/runtimes/text/acp.rs、claude.rs 和 codex.rs 分别发送 ACP 图片块、Claude 图片源和 Codex 内嵌图片。ACP 先核验图片能力。

[PROTOCOL]: Update this header on change, then check AGENTS.md
