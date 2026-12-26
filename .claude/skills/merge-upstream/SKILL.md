---
name: merge-upstream
description: 合并 Sip 官方仓库（joeseesun/sip）的最新更新到本地改版并重装。当用户说「合并官方并重装」「合并官方更新」「同步官方 Sip」「官方更新了，合进来」时使用。查看官方新增内容，合并时保留用户本地的所有改动，跑检查与全量测试，再用 install-local.sh 重装。
---

# 合并官方并重装

用户的 Sip 是官方 `joeseesun/sip` 的本地改版（fork：`origin` = `dotnot2014/sip`，工作分支 `local/read-aloud-clip`）。目标是**拿到官方新功能，同时一处都不冲掉用户的本地改动**。全程用中文汇报。

## 0. 准备

```bash
cd /Users/wumingye/GitHub/claude/sip
export PATH="$HOME/.local/bin:$PATH" RUSTUP_TOOLCHAIN=1.99.1
T=.claude/skills/merge-upstream/scripts/merge_tools.py
```

- `git status --short` 有未提交改动时，先看清是什么，单独提交（说明是本地改动），不要和合并混在一起。
- 确保有官方远程：`git remote add upstream https://github.com/joeseesun/sip.git 2>/dev/null; git fetch origin; git fetch upstream --tags`。
- 本地 `main` 落后 `origin/main` 时先 `git merge --ff-only origin/main`（用户可能在别的机器推过本地改动）。
- **停掉正在运行的开发版**（`bash scripts/dev.sh` 起的 `nsh run`）：只停自己启动的后台任务；`/Applications/Sip.app` 由安装脚本负责退出。
- **磁盘空间**：`df -h /System/Volumes/Data`。一次「check + 全量测试 + Release 打包」需要约 **25 GB**；可用不足 25 GB 时，先删可重建的编译缓存再开工：`target/debug`（开发/测试产物，10–15 GB）、`ext/sip-native/target`（check 产物，约 8 GB）、`ext/sip-cli/target`。不要删 `target/runner`、`target/describe`、`.nsh`（打包复用），也不要碰项目外的文件。测试跑完、打包前再看一次，空间紧就再删 `target/debug` 和 `ext/sip-native/target`。

## 1. 摸清两边各改了什么

```bash
MB=$(git merge-base HEAD upstream/main)
git log --oneline HEAD..upstream/main | wc -l        # 官方新增提交数
git log --oneline HEAD..upstream/main | head -60     # 官方更新内容（版本号看 chore(release) 提交）
git log --oneline $MB..HEAD                          # 本地改动清单
git diff --stat $MB HEAD                             # 本地改了哪些文件
```

没有新提交就告诉用户「已是最新」，跳过合并，按需只重装。

记下本地改动的功能点（下面「已知本地改动」也要逐条核对），合并后逐项确认还在。

## 2. 合并

```bash
C=<scratchpad>/sip-conflicts.txt                                  # 用会话 scratchpad，不用 /tmp
git merge --no-ff --no-commit upstream/main
git diff --name-only --diff-filter=U > $C
git checkout --conflict=diff3 $(cat $C)                          # 三方对比，看得到 base
python3 $T headers $(cat $C)                                     # 自动合文件头冲突
python3 $T maps GEMINI.md src/GEMINI.md src/components/AGENTS.md # 模块地图（有冲突时）
python3 $T left $(cat $C)                                        # 剩余冲突
```

`pick` 的 `{"text": ...}` 里换行必须是真换行。用 Python 生成命令时用 `shlex.quote(json.dumps(...))`，**不要用 `repr()`**，否则文件里会写进字面的 `\n`（上次 `updater.ts`、`web_clipper.rs` 文件头就出过这个错）。处理完用 `grep -n '\\n \* \[' 文件` 复查。

文件头冲突（`[INPUT]/[OUTPUT]/[POS]`）的做法：以官方新文本为底，把本地新增的那句说明和 exports 名补进去。

逐个看剩余冲突块（`awk '/^<<<<<<< /{p=1} p{print FNR": "$0} /^>>>>>>> /{p=0}' 文件`），用
`python3 $T pick <文件> '["ot","theirs",{"text":"..."}]'` 按块处理。原则：

1. **双方都是新增**（新 props、新函数、新 import）→ 两边都要（`ot`/`to`），注意闭合括号只保留一份。
2. **官方重写了同一处逻辑** → 以官方新结构为底，把本地的行为补进去，而不是整段保留旧代码。先读官方新实现（`git show upstream/main:路径`）再决定。
3. **官方做了和本地一样的功能**（例如本地加过 AI 回答朗读，官方后来也加了）→ 用官方组件和样式，把本地独有的行为（后台连播、迷你条接管、失败提示等）补到官方组件上；避免出现两个按钮或两套逻辑。
4. **官方已用别的方式修好本地修过的 bug** → 用官方的，删掉本地遗留的无用变量。
5. 本地刻意的默认值（如不自动下载官方更新）一律保留本地值。
6. 拿不准、会改变用户可见行为的取舍，合并后在汇报里讲清楚。

清完后：

```bash
git grep -n -E "^(<<<<<<<|>>>>>>>|\|\|\|\|\|\|\|) " -- .   # 必须为空
python3 $T dupcheck $(cat $C)                              # 文件头不能有重复拼接
git add -A
```

然后按文末「已知本地改动」表逐项 `grep` 关键符号，确认都还在；自动合并（无冲突）的文件也要核对。

### NSH 版本

官方可能升级 NSH。打包前 `install-local.sh` 会要求本机 `nsh --version` 与 `ext/sip-native/Cargo.toml` 里 `nsh-core = "=X.Y.Z"` 完全一致：

```bash
grep '^nsh-core' ext/sip-native/Cargo.toml; nsh --version
# 不一致时用官方安装脚本升级到同一版本（装到 ~/.nsh，链接 ~/.local/bin/nsh）：
curl -fsSL https://nsh.dev/install.sh | NSH_VERSION=vX.Y.Z sh
```

用户第一次装 NSH 时同意过这个官方脚本；升级前在汇报里说明版本变化。NSH 升级后旧的 `target/debug` 全部作废，可直接删掉腾空间。

## 3. 检查与测试

```bash
nsh check
SIP_DATA_DIR="$(mktemp -d)" SUBCAST_DATA_DIR="$(mktemp -d)" nsh test > 日志 2>&1; grep -E "^✗|tests:" 日志
```

（全量约 5 分钟，放后台跑；`nsh test` 只接受一个路径参数，单测逐个文件跑。）

- 先 `bash scripts/prepare.sh` 再跑 check/test。全量测试连编译约 10 分钟，必须后台跑。
- 日志里出现 `No space left on device` 不是代码问题：按第 0 步删缓存后重跑。
- 测试名里带 failed / denied 的（如 `AssistantVoice.test.tsx › 录音失败可直接继续打字 failed`）是用例名，前面是 ✓ 就是通过；只看 `✗` 开头的行和最后的 `N tests: … failed`。
- 失败项要分清：对失败测试所在文件跑 `git diff --stat upstream/main -- 文件`，**与官方无差异**的视为官方原有问题，汇报时如实说明「没在官方原版上复跑」。已见过的官方原有失败：
  - `cards::tests::rss_xhs_generate_isolates_cache_keys_by_target_count_and_inherits_setting`
  - `http_client::tests::invalidation_clears_cached_client`（全局状态，并行测试时偶发）
  - `web_clipper::images::tests::offline_original_or_thumbnail_does_not_reopen_the_network`（tokio 运行时在异步上下文释放）
- 合并引入的失败要修。若官方测试与本地刻意的行为冲突（例如本地把短句合并成段朗读），保留本地行为，改测试预期并在测试里注明「本地改动」。

## 4. 提交并重装

```bash
git commit -F -   # 标题：合并官方 vX.Y.Z，保留本地 … 改动；正文逐条写重叠处如何取舍；结尾加 Co-Authored-By
./scripts/install-local.sh --verify-symbol /diagnostics/window-placement
defaults read /Applications/Sip.app/Contents/Info.plist CFBundleShortVersionString
```

`--verify-symbol` 用本地独有的路由，可证明装上的是带本地改动的新包。禁止手敲 `nsh package` + `ditto`。

Release 打包约 10–15 分钟，放后台跑并把输出写进 scratchpad 日志；完成后核对日志里的「✓ 命中」「已安装并启动」、`CFBundleShortVersionString` / `CFBundleVersion`、`pgrep -fl /Applications/Sip.app/Contents/MacOS/Sip`，再看一眼 `df -h` 剩余空间。

**不要自动推送**。汇报后问用户是否推送：`git push origin HEAD:main local/read-aloud-clip`。

## 5. 汇报（中文）

- 官方从哪个版本更新到哪个版本、多少提交、主要新功能（3–6 条）。
- 本地改动逐项确认仍在。
- 与官方重叠处各自怎么取舍、对用户有什么可见影响。
- 测试结果（通过/失败数，失败项是否原本就有），已装版本号。
- 环境变化：NSH 是否升级、删了哪些编译缓存、当前磁盘剩余。
- 建议用户手动试的点；最后问是否推送到 GitHub。

## 已知本地改动（合并后逐项核对，新增本地改动时更新此表）

| 功能 | 关键位置 |
|---|---|
| AI 回答朗读后台连播、迷你朗读条接管、文章「大白话讲解」自动随机下一篇 | `src/store/readAloud.ts`、`src/components/ReadAloudMiniBar.tsx`、`AnswerSpeechButton.tsx`（在屏登记 `setInlineTtsHost`）、`TtsTransportBar.tsx`（autoNext / onNextItem） |
| 朗读语速修复、短句合并成段、提前预取 | `src/utils/ttsController.ts`（rateTouched / applyRate / 预取）、`src/utils/ttsText.ts`（packSpeechSentences / extractAnswerSpeechSentences） |
| YouTube/B 站剪藏进音视频库 | `ext/sip-native/src/web_clipper.rs`（`is_clip_media_url`，`prepare_clip_html` 跳过视频页） |
| 侧栏按文章/播客/视频/动态分组 | `src/utils/sidebarOrder.ts`（SIDEBAR_MODALITY_GROUPS）、`SidebarSubscriptions.tsx` |
| 字幕导入 SRT/VTT/LRC/JSON | `ext/sip-native/src/subtitle_import.rs`、路由 `/media/transcription/import`、`MediaTranscriptBody.tsx` |
| 本地版默认不自动下载官方更新 | `src/store/updater.ts`（`autoDownloadUpdates` 默认 false，`localAutoDownload`） |
| 安装脚本等 Sip 完全退出再覆盖 | `scripts/install-local.sh`（pgrep 等待循环） |
| 显示器断开后恢复窗口位置 + 诊断日志 | `src/utils/windowPlacementGuard.ts`、`App.tsx`、路由 `/diagnostics/window-placement` |
