# PM-004: NSH `.built` 缓存复用旧 Rust 二进制导致前新后旧

- **严重级别**：P1（本地开发与交付）
- **涉及模块**：`scripts/install-local.sh`、`target/runner/nsh-app-*-macos-app`

## 现象与根因

直接手敲 `nsh package` + `ditto` 覆盖安装时，NSH 的 `.built` 缓存可能误复用旧的 `target/runner/nsh-app-*-macos-app` 二进制，造成界面已经是最新 TSX 代码，但底层 `ext/sip-native` 仍是旧内核（新路由 404 或新字段缺失）。

## 修复与红线

- 每次改动完成并通过 `nsh check` 与隔离环境 `nsh test` 后，统一执行 `./scripts/install-local.sh`。
- 凡涉及 `ext/` Rust 改动，必须附带 `--verify-symbol <新增路由或字段名>`，由脚本自动清理陈旧 runner 缓存、校验 `.app/Contents/MacOS/Sip` 与最新 runner 的 SHA-256 完全一致，再安装到 `/Applications/Sip.app` 并启动。

## 教训

- 绝不信任未经过符号或 SHA-256 校验的本地增量打包结果。
