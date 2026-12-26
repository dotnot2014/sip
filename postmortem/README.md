# Postmortem 事后分析报告索引

本目录沉淀 Sip 真实踩过的重大故障与架构红线，供工程师与 AI Agent 在排查问题、修复 Bug 或改动相关模块前先行检索。

## 使用规则

- **动手前先查**：修改本机回环 HTTP、流式对话状态、SQLite FTS5 索引、NSH 打包缓存、学习助理连续性或跨平台应用图标前，先查阅对应编号报告。
- **同类问题二次出现时必须升级**：补齐专项围栏测试，避免只修表象。

## 严重级别定义

| 级别 | 定义 | 示例 |
| --- | --- | --- |
| **P0** | 安全边界失效或核心数据/对话丢失 | 本地端口跨站调用、流式消息被旧快照覆盖 |
| **P1** | 性能退化、核心功能失配或构建产物流失 | FTS5 全虚拟表扫描、旧 runner 缓存错配 |
| **P2** | 局部体验受损，有临时绕过方式 | 非致命渲染问题、局部布局异常 |
| **P3** | 轻微视觉或边缘情况问题 | 文案截断、极罕见输入 |

## 报告索引

| ID | 标题 | 严重级别 | 相关模块 | 围栏测试 / 防护 |
| --- | --- | --- | --- | --- |
| [PM-001](./001-loopback-origin-host-exposure.md) | 本地回环 HTTP 服务缺少 Origin / Host / Sec-Fetch-Site 守卫 | P0 | `mcp_http.rs`, `book_server.rs` | `origin_guard.rs` + `origin_guard_cases.json` |
| [PM-002](./002-chat-snapshot-clobber-and-optimistic-identity.md) | 延迟快照覆盖流式对话与乐观气泡身份漂移 | P0 | `src/store/assistant.ts`, `src/store/appStore.ts` | `src/utils/threadLedger.ts` + `tests/ThreadLedger.test.ts` |
| [PM-003](./003-fts5-unindexed-rowid-and-vacuum-drift.md) | SQLite FTS5 文本主键在 VACUUM 后的隐式 rowid 漂移与全表扫描 | P1 | `rss_fts.rs`, `rss_db.rs` | `article_search_keys` + `perf_baseline::sqlite_explain_query_plan_guards` |
| [PM-004](./004-nsh-runner-cache-and-dual-target-drift.md) | NSH `.built` 缓存复用旧 Rust 二进制导致前新后旧 | P1 | `scripts/install-local.sh`, `target/runner/` | `--verify-symbol` + SHA-256 一致性校验 |
| [PM-005](./005-assistant-continuity-and-citation-grounding.md) | 学习助理混淆作品内容与读者经历、丢失学习轮次回执 | P1 | `learning_assistant/` | `continuity/tests.rs` + `study_turn_tests.rs` |
| [PM-006](./006-cross-platform-app-icon-padding.md) | Windows / Linux 复用 macOS 留白图标导致任务栏缩水 | P2 | `nsh.json`, `assets/app-icon*.png` | `scripts/check-sip-guards.mjs` + `scripts/release.sh` |
