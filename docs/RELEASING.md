# 发布 Sip · 细品 / Releasing Sip（Agent & 维护者操作手册）

Sip 的正式发布、抢先体验（Beta）发布与 Apple 公证（Notarization）单一事实手册。**所有未来开发 Agent 与维护者在执行发版前必须先阅读本文，一律通过 [scripts/release.sh](../scripts/release.sh) 发布，严禁手动拼装 `gh release create` 或颠倒清单上传顺序。**

---

## 全平台稳定版的默认路径

以用户说“发版”为公开指令。平时把测试、编译、公证、差分和大文件上传前移。
主干刚更新或机器休眠时，先看当前提交的进度。五分钟是热候选的公开目标。
不得把主干推送、备包成功或草稿可见当成公开授权。

### 日常合并

- 提交下个补丁版的离线说明。更新 `src/utils/whatsNew.ts` 的首项和四份 `locales/*.json`。
  按条目顺序使用三至五项 `t("release052.键名")`。版本改变时更新组名。
  例如当前 `0.5.1+32` 自动计算出 `0.5.2+33`。正式发版前保持 `nsh.json` 不变。
- 所有者向 main 推送后，`prepare-main.yml` 并行派发 Windows 和 Linux。
  回执写入准确的提交、版本和任务号。仅 README 或版本号变化时跳过，避免发布循环。
  自动任务只取消旧提交的自动候选，保留手动构建。
- 登录中的 Mac 每 45 秒向 GitHub 核对主干事件。无入站端口。
  客户端只接受固定仓库和所有者的成功主干回执，包括重跑人、摘要和所属提交。
  公开仓库的 PR、分支工作流和任意远程命令没有本机执行入口。
- 两个独立 main 副本分别跑回归、`release.sh app … --prepare`。
  每次使用独立数据目录。Rust 测试串行执行，避免干扰检索耗时断言。
  测试进程的 SUBCAST_TEST_AGENT_DIR 指向临时空目录。
  NSH 测试宿主和同时设置此变量与 SIP_DATA_DIR 的进程使用动态端口。重启日用版时复验浏览器能从 41937 连回原书库。
  退出清理测试单独指定模拟工具。正式构建不读取这个开关。
  NSH 同时运行四个测试文件。大书架保留 2,923 本样本。
  后台计时器合并唤醒。仅两项长滚动各限时 45 秒，其他测试沿用各自上限。
  从上一正式版还原两种架构的差分，比对完整归档。保留全量回退。
- 全部通过后，`release.sh` 的内部 `--stage-ci` 步骤预传未公开草稿。
  当前四语双差分配置上传 18 件。清单和签名留在本机。
  草稿对有写权限的协作者可见。没有正式标签。不会更新官网或替换日用应用。
  同版新提交仅更新本机登记过的草稿，按编号和原摘要核对。未知附件、人工编辑、同版标签都会阻断。

### 安装和发布

首次配置或更新运行客户端时，在已同步到 main 的干净源码中执行以下命令。
需要文末的签名凭证、完整书目、Rust 1.99.1、NSH、Python 3.9+、Node、FFmpeg 和已登录的 gh。
仅在受信的 Mac 用户下安装。所有者需评审将要合入的源码和工作流。

```sh
git fetch origin main
python3 -B scripts/assets-manifest.py --verify
python3 -B scripts/ci_runner.py install
sip-ci status
```

服务名为 `ai.qiaomu.sip.ci`。启动配置位于 `~/Library/LaunchAgents`。
更新时等待旧服务退出。仅当启动返回 5 且服务未注册时短暂重试。
程序、双副本、官网副本、回执和日志在 `~/.local/share/sip-ci`。
`sip-ci uninstall` 卸载登录服务，保留候选和日志。运行客户端不自动替换自身。
本机休眠、离线或注销时云端仍可打包。恢复登录和网络后只处理最新主干。

```sh
# status 中 source 必须等于当前远端主干，且 phase 为 ready
sip-ci status
SHA="$(git ls-remote origin refs/heads/main | awk '{print $1}')"
# 可选的只读检查。正式发版已内置同一复验，无需跑两次。
sip-ci verify "$SHA"
# 仅在用户明确要求公开后执行
sip-ci publish "$SHA"
```

公开时，客户端复核回执、平台任务、文件、公证、签名与草稿。
它调用 `release.sh` 的内部 `--from-ci` 路径。仅提交 `nsh.json` 并推送。
随后调整同一草稿的目标，最后上传 `latest.json` 和 `latest.json.sig`。
核对全部附件的大小和摘要后公开。线上验包通过后，并行同步官网、README 和 Homebrew。
只派发 `joeseesun/homebrew-tap` 的 `app=sip`，复验两种架构的摘要。

### 状态与恢复

| 状态 | 操作 |
| --- | --- |
| `syncing` / `testing_and_packaging` / `uploading` | 在 status 中找到日志。测试另存为 `logs/<提交>-test.log`。等当前任务结束。 |
| `ready` | 可复验。发布命令绑定完整的主干提交和草稿编号。 |
| `notes_required` | 已预传，禁止公开。补齐四语离线说明后合入 main。 |
| `skipped` | 此次推送跳过备包。只认可与当前 main 一致的验收记录。 |
| `blocked` / `failed` | 查看派发和本机日志。临时故障排除后执行 `sip-ci retry`。失效的产物须重跑该提交的主干派发。 |
| `publishing` / `publish_interrupted` | 保留输出和草稿记录。先检查远端版本提交、标签、草稿与公开状态。禁止再次备包覆盖现场。 |

已公开但渠道同步失败时，从独立 `package` 副本运行 `python3 scripts/sync-release.py v版本 --with-cask`。
追加 `--check` 仅检查。中断后运行 `sip-ci recover <原候选完整提交>` 复核已公开的同一草稿及所有渠道。
复核通过才解除本机保护锁。该命令不会上传或公开草稿。
正式草稿续传要求已有数字编号的正式记录，见第五节。
`candidate-v版本.json` 只记录预传，不能直接续传为正式版。
已有候选时不要另起同版发布。下文的单独备包和完整构建命令适用于没有预传草稿的情形。

## 一、2×2 发版决策矩阵（Agent 必看）

Sip 拥有两条正交发布轴：**打包载体（`ota` vs `app`）** × **触达频道（`stable` vs `beta`）**。

### 1. 先选载体：`ota` 还是 `app`？（由 `git diff` 决定，不靠猜测）

| 自上次 `app` 发版 tag 起的改动范围 | 必须选择 | 原因 |
| --- | --- | --- |
| 改动 100% 落在 `src/`、`locales/` 或普通前端静态资源 | **`ota`**（`.nshpkg` 热更新） | 几百 KB，客户端后台静默拉取，秒级生效，无需重新公证 |
| 触及 `ext/`（Rust `sip-native` / `subcast-core`）、`book-engine/`、`assets/app-icon*`、`nsh.json` 非 `version`/`build` 字段（如 `updater.channels` / 权限 / 依赖）或 NSH Runtime 升级 | **`app`**（双架构公证 App + DMG + zstd 差分补丁） | OTA 包无法替换原生二进制、权限或 `nsh.json` 元数据 |

> **自动硬护栏**：`scripts/release.sh ota` 会自动对比上一个稳定版 `app` tag 到 `HEAD` 的 `git diff`。一旦检测到 `ext/`、`book-engine/`、图标或 `nsh.json` 非版本字段变更，脚本会**直接拒绝执行**并要求改用 `app`（仅在确认不影响已安装原生壳时可加 `--force-ota`）。拿不准时一律走 **`app`**。

### 2. 再选频道：`stable` 还是 `beta`？

| 目标人群 | 命令参数 | GitHub Release Tag | 是否改写 `main` 的 `nsh.json` 与官网 |
| --- | --- | --- | --- |
| 全量正式用户（默认） | 不加 `--beta` | `vX.Y.Z`（`app`）或 `vX.Y.Z-ota.N`（`ota`） | **是**（提交推送 `nsh.json` 并运行 `sync-release.py`） |
| 抢先体验内测用户（开启「设置 › 关于与更新 › Beta 频道」） | 加 `--beta` | 固定 Prerelease 标签 `beta` | **否**（不动 `latest`、不推 `nsh.json`、不改官网） |

### 3. 版本号与 `build` 规则（NSH 硬约束）

- `nsh.json` 的 `build` 是 `app` 与 `ota` 共享的**全局单调递增整数**，NSH 具备回滚保护，任何低于或等于当前运行 `build` 的包都会被拒绝。
- **Beta 毕业转正式版**：Beta 版 `app` 使用 prerelease 语义版本号（如 `0.4.1-beta.1`），正式发布时去掉后缀（`0.4.1`）。因为 semver 中 `0.4.1 > 0.4.1-beta.1`，Beta 用户会自动平滑升级至正式版。
- **未发过 Beta 时的安全兜底**：客户端开启 Beta 频道后若遇到 `beta/latest.json` 返回 404，会自动静默降级检查正式版频道并友好提示，不会报红。

---

## 二、客户端更新

Windows 通过「设置 → 关于与更新 → 检查更新」读取最新正式版。客户端核对版本号、文件名和安装包状态。下载后退出 Sip，将完整的 ZIP 解压到新目录并运行 `Sip.exe`。Windows 不应用 macOS 的更新包或差分包。Linux 预览版使用官网完整包。

### macOS

- **自动后台下载 + 退出时静默安装**：默认开启（用户可在「设置 › 关于与更新」关闭）。启动 Wave 2 后静默检查，之后每 6 小时周期复查；发现新版后后台下载（离开设置页不中断）、验签并自动调用 NSH `installOnQuit()`，不打断当前阅读；用户也可随时点击侧栏胶囊、顶部菜单栏「Sip → 立即重启更新…」或 `⌘K` 一键重启生效。
- **Beta 频道开关**：默认关闭，位于「设置 › 关于与更新」，面向希望提前体验新功能的用户开放。
- **跳过此版本**：持久化在客户端 `Storage` 中，后台检查忽略该版本。手动检查遵守自动下载开关，但已跳过的版本仅展示，点下载后才取消跳过。后台下载失败时在关于页显示原因。

---

## 三、多语言 Release Notes 撰写规范

Release Notes 会直接展示在更新卡片和升级后的右下角「Sip 已更新」浮窗中，面向用户而非开发者：

- 控制在 **3～5 条短句**，使用动词开头、面向用户价值（避免内部函数名、文件名、重构术语）。
- 默认正文为简体中文，**强烈建议同时传入 `--notes-en`**（英文界面用户会自动只拉取 `notes.en.md` 显示英文日志；繁体中文传 `--notes-zh-tw`，日文传 `--notes-ja`）。

示例：
```sh
# 1. Beta 抢先体验（OTA 热更）
./scripts/release.sh ota \
  "- 新增后台静默下载与退出时自动安装\n- 侧栏与顶部菜单栏支持一键重启更新" \
  --notes-en "- Added silent background downloads with install-on-quit\n- Added one-click restart actions in Sidebar and macOS menu bar" \
  --beta

# 2. 正式版完整发版（App + 双架构公证 + DMG + zstd 差分 + 官网同步）
./scripts/release.sh app 0.4.1 \
  "- 全新零打扰自动更新系统（支持后台下载、退出静默安装与 Beta 频道）\n- 顶部原生菜单栏集成检查更新与一键重启" \
  --notes-en "- Zero-friction auto-updater with background download, install-on-quit, and Beta channel\n- Native macOS menu bar integration for updates"
```

---

## 四、环境与凭据前提

执行发布前确认以下本机凭据已就绪（切勿把私钥或密码写入仓库）：

1. **NSH 更新与热更新签名密钥**（`~/.config/sip-release-keys/`）：
   - `release.secret` / `release.cert`：签名 `.nshpkg` 热更新包。
   - `update.secret`：签名 `latest.json`（生成 `latest.json.sig`）。
   - `archives/`：存放上一版本 `Sip-<ver>-macos-*.tar.gz`，用于自动生成 `zstd` 差分补丁。
2. **Apple Developer ID 签名证书**：本机登录钥匙串中存在 `"Developer ID Application: xiangyang qiao (BRCU3DPFH4)"`（Team `BRCU3DPFH4`）。
3. **Apple 公证 Keychain Profile**：名称固定为 **`notary`**（与 SubCast 共用）。确认命令：
   ```sh
   xcrun notarytool history --keychain-profile "notary"
   ```
   若新机器尚未录入，一次性配置：
   ```sh
   xcrun notarytool store-credentials "notary" \
     --apple-id "<apple-id>" \
     --team-id "BRCU3DPFH4" \
     --password "<app-specific-password>"
   ```
4. **GitHub CLI**：`gh auth status` 已登录 `joeseesun` 且屏幕保持解锁（确保可以无阻塞访问钥匙串签名）。

---

## 五、标准发版流程（自动化门禁）

### 1. 发布前校验与干跑

```sh
export RUSTUP_TOOLCHAIN=1.99.1
nsh check
SIP_DATA_DIR="$(mktemp -d)" SUBCAST_DATA_DIR="$(mktemp -d)" nsh test tests/Updater.test.ts
./scripts/release.sh app 0.4.1 "发布说明" --notes-en "Release notes" --dry-run
```

确认无误后提交代码并推送 `main`。

### 2. 提前准备全平台安装包

发布完整应用前核对 `src/utils/whatsNew.ts` 的本版条目。离线说明使用相同版本和文案。
在与远端 main 完全一致的干净提交上运行。示例版本号按实际情况替换。
`--prepare` 触发两端候选构建、Mac 双架构打包和 Apple 公证。
它不改源码版本，不推送 Git，不创建标签，也不上传 Release。
仅测试本机时改用 `--dry-run`。该选项仍会公证新包。

```sh
./scripts/release.sh app "$VERSION" "$NOTES" --notes-en "$NOTES_EN" --prepare
# 决定公开时，在同一工作区的 main 上用相同版本和说明运行
SIP_WAIT_FOR_DESKTOP=1 ./scripts/release.sh app "$VERSION" "$NOTES" --notes-en "$NOTES_EN"
```

- 从准备开始计时。单独记录公开上传、线上验真和官网同步耗时。缓存重试耗时不能代表首次发版。
- Mac 优先使用 rustup 所选工具链的 Cargo。原生 runner 保留优化级别，使用 16 个代码生成单元并关闭全量 LTO。包体会增加。Mac 可设置 `SIP_NATIVE_PROFILE=nsh` 恢复 NSH 原配置。
- `.nsh/notarized/` 每个架构保留一组应用归档和镜像。重新签名后比对完整 CodeDirectory 摘要。复核两份文件摘要、系统签名、公证票据和镜像中的应用。
- `.nsh/signed-manifest/` 保留上次签名清单和差分包。Node 验证清单，NSH 验证新旧热更新包。仅忽略热更新包的签名时间和签名字节。包内容、版本、说明、归档、旧版基准或公钥不符时重新生成。
- 无 Node 时仍由 NSH 生成差分和清单。`SIP_REUSE_NOTARIZED=0` 关闭公证和清单复用。
- Windows 和 Linux 每次核对原任务、重跑次数、有效期及下载摘要。失效时重取原任务产物。
- 全平台候选从同一 Linux 构建作业取回原 `Sip-linux-{candidate}` 和独立 `Sip-appimage-{candidate}`。
  两个产物必须属于同一源码、候选版本和构建号。脚本核对压缩包与 AppImage 的启动步骤均已通过。
- AppImage 按 GitHub 产物编号下载。先复核产物 ZIP 的摘要，再复核 `Sip-<ver>-linux-x86_64.AppImage`
  类型和 `.sha256`。任一文件缺失或不符时停止。成功后将两件写入 `.nsh/release-out/`。
  本机按产物编号保留已验收的原始 ZIP。复用前核对 GitHub 字节数和摘要，在空目录解包并重新验收。
  缓存缺失或损坏时重新下载。云端始终从对应任务取件。发布前复验两个产物的摘要、任务编号及运行次数。

### 3. 一键执行发布

`scripts/release.sh` 在 `app` 模式下默认对 macOS 双架构（`SIP_MACOS_ARCHES="arm64 x86_64"`）严格按以下顺序执行（若证书或 `notary` profile 不可用则立即失败中止，绝不静默跳过公证）：

1. （仅 `ota` 模式）执行 `git diff` 护栏检查，拦截包含原生层变更的误发。
2. 更新 `nsh.json` 的 `version` 与 `build`（`--dry-run` 和 `--prepare` 仅写临时目录）。
3. 全平台模式先派发桌面构建。运行 `nsh publish` 构建并签名 `.nshpkg` 增量热更新包。
4. 依次对 `arm64`（Apple Silicon）与 `x86_64`（Intel）打包、剥离符号（`strip -x`）、Developer ID 签名。每个架构签名后立即独立公证。每个架构先做 **Apple 公证并装订 `Sip.app`**，**装订完成后**再用 `COPYFILE_DISABLE=1 tar -czf` 生成 `.tar.gz`。
5. 基于已装订 `Sip.app` 制作、签名、公证并装订双架构 `.dmg`（同时输出稳定直链 `Sip-macos-arm64.dmg` / `Sip-macos-x86_64.dmg`）。
6. 两份应用归档落盘后，在临时目录生成差分、多语言说明和签名清单。与镜像公证和桌面验包并行。任一失败即丢弃临时清单。全部通过后才移入发布目录。
7. 全平台发布先核验两端候选包。仅提交推送 `nsh.json`（正式版），再按 **「先安装包/差分包/多语言说明 → 最后 `latest.json` 与 `latest.json.sig`」** 顺序上传至 GitHub Releases。
8. 并发检查下载链接。清单、签名和 AppImage 校验文件必须 HTTP 200 且与本机逐字节相同。
   安装包、说明、补丁和其他校验文件必须 HTTP 200 且大小相同。验真后再轮换上版归档。
9. 正式版自动运行 `scripts/sync-release.py` 同步官网与 README。

> 临时本地调试如需跳过耗时数分钟的 Apple 联网公证，可设置 `SIP_SKIP_NOTARIZE=1`（仅配合 `--dry-run` 调试，正式发版严禁跳过）。

---

### 4. GitHub 草稿复制、并发上传与续传

全平台正式发布（`SIP_WAIT_FOR_DESKTOP=1`）现已**默认开启云端草稿补齐（`SIP_GITHUB_COPIES=1`）**，避免从本机重复上传双架构镜像别名与 Windows/Linux 安装包。如需强制从本机直传全部文件，可显式设置 `SIP_GITHUB_COPIES=0`。
本机与云端上传均默认并发执行（`SIP_UPLOAD_CONCURRENCY`，本机默认 4，CI 默认 6），并自动对临时网络错误/5xx 使用 `--clobber` 重试；macOS DMG 改用 `ULFO`（LZFSE）压缩并与 `tar.gz` 归档并行制作。
仓库所有者须能手动触发 `copy-release-assets.yml` 和写入草稿。
只读 `audit` 不上传文件。签名密钥始终留在本机。

```sh
SIP_WAIT_FOR_DESKTOP=1 ./scripts/release.sh app "$VERSION" "$NOTES" --notes-en "$NOTES_EN"
# 如需禁用云端草稿复制，改用本机并发直传：
# SIP_WAIT_FOR_DESKTOP=1 SIP_GITHUB_COPIES=0 ./scripts/release.sh app "$VERSION" "$NOTES" --notes-en "$NOTES_EN"
```

1. 本机核对版本提交、两个候选任务和全部文件。创建未公开草稿。
2. 本机先传带版本号的镜像，再按大小从大到小上传其余唯一文件。云端同时读取候选任务和已上传的镜像。
3. 云端核对任务来源、提交、运行次数和八份摘要。复核同一次 Linux 构建的两项启动验收和产物编号。仅向指定草稿补齐两个镜像别名、Windows ZIP、Linux 压缩包、AppImage 与三个校验文件。
4. 本机核对草稿内容、文件名、字节数和 SHA-256。最后上传签名清单，再核对整套文件并公开。

若上传中断，先确认草稿编号和复制任务终态。保留 `.nsh/release-out/` 和 `.nsh/release-drafts/`。
不要启动另一轮打包。新打包会重建输出目录。
在相同的干净 main 运行下列命令。该命令会在验证通过后正式公开。

```sh
./scripts/release.sh app "$VERSION" --resume-draft "$DRAFT_ID"
```

续传按原计划补齐缺失文件。原计划没有 AppImage 的旧草稿仍可续传。
已上传的内容、草稿说明、目标提交或本地文件改变时立即停止。
若版本已公开，不再续传。先复核线上下载，再单独恢复未完成的同步。

---

## 六、事故排查与回滚指南

1. **Apple 公证中断或复核**：
   ```sh
   xcrun notarytool history --keychain-profile "notary"
   xcrun notarytool log <submission-id> --keychain-profile "notary"
   spctl -a -t exec -vv .nsh/out/Sip.app
   spctl -a -t open --context context:primary-signature -v .nsh/release-out/Sip-0.4.1-macos-arm64.dmg
   ```
   两项均应打印 `accepted` 与 `source=Notarized Developer ID`。重打已装订 `.app` 的 `.tar.gz` 后，务必删掉旧 `.patch` 重新运行 `nsh update-manifest`，再用 `gh release upload <tag> --clobber` 先覆盖大文件、最后覆盖 `latest.json` 与 `latest.json.sig`。
2. **撤回有问题的 Beta 版本**：
   直接删除 `beta` Prerelease（`gh release delete beta --repo joeseesun/sip --yes`），客户端会自动降级检查正式版，不会报错。
3. **紧急修复有问题的 OTA 热更新**：
   因 NSH 具有单调 `build` 回滚保护，**不要删除旧 Release 试图降级**；正确做法是立即修复或 `git revert` 后用更高的 `build` 号再发一次 `./scripts/release.sh ota "修复说明"` 覆盖上线。

---

### Windows 和 Linux 构建缓存

Linux 分别记录软件包索引、GTK 和 NSH 下载耗时。更新 NSH 时同步修改两个工作流的 `NSH_VERSION`，核对 `NSH_LINUX_SHA256` 与 `NSH_WINDOWS_SHA256`。本机 CLI 版本须与 `ext/sip-native/Cargo.toml` 的精确版本一致。同步更新原生库与 CLI 的 Cargo.lock，首次打包走完整应用更新。
对照 longbridge/nsh 发行页、校验文件和实际下载，三份 SHA-256 须一致。

NSH 在根目录的 `target` 编译依赖。Cargo 清单在 `ext/sip-native` 和 `ext/subcast-core`。
缓存键区分编译任务、平台、Rust 工具链和 NSH 依赖。

两端保留原生代码的优化等级。runner 关闭跨库全量链接优化，使用 16 个代码生成单元。
检查和测试仍使用各自的配置。Windows 的类型检查和翻译测试并行执行，两项均须成功。随后运行桌面文件与 WebView2 测试。检查三页 A4 的尺寸、中文文件名、重名保护、系统回收站、动态页面和系统朗读。视频须验证全高清尺寸、四边像素、原音与静音时长、可开关字幕及双语烧录时间。`Sip-A4-sample` 和 `Sip-video-sample` 只保留合成样本，不加入正式包。

Windows 布局任务使用原生窗口校验剪藏窄栏和纯墨深色开关。
`Sip-Windows-clips` 保存 250 点剪藏栏的暗色截图和四语 115% 字号截图。
`Sip-Windows-reading` 保存阅读和助理操作截图。366 点窄窗用合成回执检查听写确认、完成和取消。
`Sip-Windows-switch` 保存开关截图。这三组截图都不进入发布包。

Windows 打包任务在包含中文、空格和井号的目录解压 ZIP。以隔离的 `SIP_DATA_DIR` 和 `SUBCAST_DATA_DIR` 启动 `Sip.exe`。确认进程持续响应，并验证本机剪藏与 X 书签握手。检查和启动均成功后，才能接收候选包。
另存 NSH 的 describe、runner、Cargo.lock 和 .built 记录。
缓存键包括原生源码、依赖、Rust 编译器和保留目标版本号、去除构建号的配置。
Windows 在写入候选清单前读取 SIP_CANDIDATE。Linux 写入后使用同一目标版本。macOS 分架构重建启动程序，保留 Cargo 依赖。
命中后先校验程序摘要。NSH 再核对当前编译选项和依赖输入。
每次重新生成 TSX、安装包和校验文件。Linux 仍启动安装包并检查两个剪藏接口。
Windows 打包任务命中两个程序时跳过依赖目录。Windows 检查任务和 Linux 的 nsh check 仍需恢复依赖。
若摘要不符，停止打包并检查对应缓存。不要跳过摘要校验。
只有在 main 手动运行且留空 `release_tag` 时才保存缓存。
演练只生成 CI 产物。不会向正式版添加或替换文件。

工具链或依赖更新后，可提前在 main 执行下列演练。

```sh
gh workflow run build-windows.yml --ref main
gh workflow run build-linux.yml --ref main
```

首轮成功后再运行一次。核对 Actions 摘要中的恢复字节数、保留的库数和两次打包耗时。
若精确命中却没有库，演练会提前失败。修复目录或缓存键后再预热。
正式版遇到空缓存时告警并重新编译。签名、测试和验包照常执行。

## 七、官网与 README 同步前提

正式仓库的 `app` 和 `ota` 发布在签名清单验真通过后自动运行 `scripts/sync-release.py`（`--dry-run`、`--beta` 和其他仓库自动跳过）。需确保：
- 同级目录存在 `sip-website`，两仓均在 `main` 分支且工作区干净；
- 本机具备 Python 3.9+、Node.js 20+、npm、Chrome 与两仓推送权限。

全平台正式发布时，在原 `app` 命令前设置 `SIP_WAIT_FOR_DESKTOP=1`。
使用与远端 main 一致的干净提交。先验证 `gh workflow run` 支持返回任务地址。
通过现有两条工作流传入 `candidate`，格式为 `版本+构建号`。候选构建不得填写 `release_tag`。
三端共用版本写入逻辑。Windows 同时运行检查和打包。Linux 还会启动应用并验证两个剪藏接口。
脚本核对任务仓库、分支、提交、工作流和结果。Windows 首次任务在检查期间可先下载到临时目录。检查通过后复核产物编号。重跑时丢弃临时文件。Linux 通过后立即下载。压缩包均验证 SHA-256、包内应用标识、版本及可执行文件。
Linux 重跑缺少完整构建作业时，需重新运行完整候选。AppImage 只从本次运行的构建作业接收。
两端通过后统一发布。版本标签指向验过的源码加版本提交。发布说明末尾的隐藏标记让两条工作流跳过重复构建。

构建记录保存在 `.nsh/desktop-runs/<提交>/<版本+构建号>/`。不要把它与上传目录一起清空。
发布前中断后，在同一提交和工作区重跑原命令。保留运行中的任务，复用已完成且未过期的产物。
若未拿到派发结果，先核对 Actions。若版本已公开，只恢复未完成的同步。
若要先发布 Mac，设置 `SIP_PARALLEL_DESKTOP=0`。该模式在公开后触发两端构建。

同步脚本每 30 秒核对两端安装包与各自的 `.sha256`。
读取 GitHub 数据时，单次请求限时 30 秒。遇到断连、超时或临时服务错误，依次等待 1、2、4 秒重试。
权限、版本与校验错误立即中止。脚本不会自动重试提交或推送。
文件齐全后再更新官网与 README。等待期间官网保留上一版下载。
若出现新正式版或等待超过 75 分钟，脚本停止同步。
确认目标仍为最新正式版且构建成功后，单独重试同步。

```sh
SIP_WAIT_FOR_DESKTOP=1 python3 scripts/sync-release.py "$TAG"
python3 scripts/sync-release.py "$TAG" --check
```

未设置此开关时按现有文件同步。热更新和 `--check` 不等待。
