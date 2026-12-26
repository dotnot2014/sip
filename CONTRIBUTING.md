# 参与 Sip / Contributing

请用中文或英文提交 Issue 和 PR。大改前先说明使用场景。请使用合成数据复现，不要附上个人书库、登录资料或完整日志。安全问题请看 [SECURITY.md](SECURITY.md)。

Use Chinese or English. Describe the user-visible change, include checks and use synthetic data. Discuss larger changes first. Submit only code and assets you have the right to contribute.

## 开发与测试

按 [README](README.md#从源码运行) 准备环境。`subcast-core` 与离线词典已内嵌在本仓库 `ext/subcast-core/` 与 `ext/sip-native/assets/dict/en.json`，无需克隆相邻 `../subcast` 目录。使用 Rust 1.99.1、NSH 0.11.1、CMake 和 Xcode 命令行工具。缺少 Rust 工具链时执行 `rustup toolchain install 1.99.1`。

```sh
export RUSTUP_TOOLCHAIN=1.99.1
export SIP_DATA_DIR="$(mktemp -d)"
export SUBCAST_DATA_DIR="$(mktemp -d)"
bash scripts/prepare.sh
nsh check
nsh test
cargo test --locked --manifest-path ext/sip-native/Cargo.toml
```

`tests/` 使用合成数据。`App.test.tsx` 还会访问在线节目搜索和 RSS。可单独运行 Rust 测试。Cohere 模型下载是手动联网测试，默认跳过。不要使用发布脚本测试本地改动。

`scripts/prepare.sh` 从 `ext/sip-native/Cargo.lock` 为 NSH 的两个工作区提供初始依赖版本。发现图标库和宿主使用不同版本的 `nsh-core` 时，重新运行准备脚本，再执行 `nsh check`。同版锁文件保留。

准备脚本只在缺少快照时写入示例数据。示例必须与当前打包脚本的输出逐字节相同。`python3 scripts/assets-manifest.py --verify` 严格核对正式快照。持有授权数据时，可用 `python3 scripts/pack-hackerbooks.py /path/to/site` 将 data 和 covers 目录打包，需安装 cwebp。生成的快照留在本地。

## 本机 CLI Agent

`ext/subcast-core` 在 `vendor/oar` 内嵌 [OAR 的 Rust 本机客户端](https://github.com/botiverse/oar-rs/tree/b031cf7fa07dbc8342b21dfe6f4a868e39ec7970/src/local)。Sip 关闭 OAR 的默认功能，启用 `local`。它包含 `text`，用 `tempfile` 隔离工作目录，用 `semver` 比较版本。无需启动 OAR 服务或安装 Node.js 版 SDK。各厂商 CLI 仍有各自的运行环境要求。

更新 OAR 时按 [本机客户端清单](ext/subcast-core/vendor/oar/AGENTS.md) 核对 Windows 补丁。同步三个锁文件和 `licenses/oar-NOTICE.txt`。用下面的命令确认三个入口都只启用了 OAR 的 `local` 和 `text`。

```sh
for crate in subcast-core sip-native sip-cli; do
  cargo tree --locked --manifest-path "ext/$crate/Cargo.toml" -e features -i oar
done
```

Sip 保留用户选择的路径、代理设置、并发限制和中文提示。OAR 提供安装与登录说明，管理程序查找、厂商参数、模型协商、排队、预热和进程回收。Windows 上如果自定义批处理启动脚本无法识别，请在设置里指定原生可执行文件。

OAR 根据程序的实际路径和版本选择更新来源和升级方式。Sip 使用自己的网络设置请求版本，缓存一小时。用户确认升级后，只有 `Upgrade::Invoke` 里的参数会交给选定程序。包管理器命令和桌面升级链接仅供显示。升级结束后重新读取版本。

在 Windows 上用 Node.js 验证含中文和空格的 npm 工具路径。执行 `cargo test --locked --manifest-path ext/subcast-core/Cargo.toml --test windows_agent -- --ignored`。测试在临时目录运行，不登录账号。

在 macOS 或 Linux 上用 Python 3 模拟全部本机代理，无需安装厂商 CLI 或登录账号。测试使用临时工作目录，覆盖权限拒绝、模型选择、排队取消、异常退出、预热连接复用和 Codex 生图隔离。

```sh
cargo test --locked --manifest-path ext/subcast-core/Cargo.toml --lib agents:: agent_updates::
cargo test --locked --manifest-path ext/sip-native/Cargo.toml --lib image_gen::
cargo test --locked --manifest-path ext/subcast-core/Cargo.toml --test agent_transport
cargo test --locked --manifest-path ext/sip-cli/Cargo.toml --test agent_exit
python3 scripts/test-agent-shutdown.py
```

`agent_exit` 直接运行 `sip ask`，检查退出后工作目录和系统提示文件是否清理，也验证进程断开时返回 `runtime_exited`。最后一项测试通过 NSH 运行真实的应用入口，在模拟 CLI 尚未回答模型查询时关闭应用，检查子进程和工作目录是否已清理。

桌面端收到 `quit` 事件后会停止接收新请求，通知正在进行的探测、模型查询、预热、问答和生图任务退出，并在退出时限内关闭空闲连接。macOS 仅隐藏窗口时保留连接。

Codex 问答线程请求只读权限。用户选择 Codex 生图时，独立进程启用内置工具，并将生成图片目录作为可写工作区。两类请求共用 Codex 并发限制。协议层拒绝宿主工具请求，不能限制可执行文件自身的行为。只选择可信程序。Claude Code 在一次预热进程的生命周期内保留上下文，Codex 和 ACP 每次请求分别创建临时线程和独立会话。

## 可选：重建离线资源 / Optional asset rebuild

常规构建无需 Node.js。更新离线脚本时，在独立的空父目录下准备 Sip 和下列依赖。以下命令从 Sip 根目录执行，假定已完成 `nsh check`。使用 Node.js 24、npm 和本机 Chrome。Joka 的本地目录名沿用 `joka-mobile`。

```sh
git clone https://github.com/joeseesun/qiaomu-reader.git ../qiaomu-reader
git -C ../qiaomu-reader checkout --detach 44c04ed3c501ffc5616e184530d0574174e9b4b9
(cd ../qiaomu-reader && npm ci --ignore-scripts && node patch-pdfjs.cjs)
git clone https://github.com/joeseesun/joka.git ../joka-mobile
git -C ../joka-mobile checkout --detach 197c1fc65b9122d73fca1409db4b3b77f7887150
npm install --prefix .. --no-save --no-package-lock --ignore-scripts uqr@0.1.3 playwright@1.61.1 binaryen@134.0.0
node book-engine/build.mjs
node book-engine/build-joka.mjs
```

Run `nsh check` first to generate the TypeScript configuration. Binaryen removes Relaxed SIMD from OpenJPEG for WebKit. Run `python3 book-engine/test_pdf_scans.py` with Pillow, Playwright and its WebKit browser installed to check the offline decoders.

The reader and poster bundles are committed. Only run these commands to regenerate them. Use a fresh parent directory because npm writes dependencies to its `node_modules`. The scripts update the offline engine, Kindle converter and poster previews. Check the new files and licenses before submitting.
