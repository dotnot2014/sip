# tests/clip-benchmark/
> L2 | Parent: ../../AGENTS.md

package.json: 隔离评测依赖。扩展构建不包含 Webxtract。
package-lock.json: 固定依赖版本和完整性摘要。
corpus.json: 保存公开网址、抓取摘要、正文边界和核对过的署名日期。区分调试、留出和后续追测。
replay.mjs: 用 Chromium 隔离重放原网页。两版扩展与 Webxtract 共享输入。输出送交 Rust 的剪藏请求。
score.mjs: 解析实际写入的 Markdown。按首批与追测分组。按原始网页测量正文片段、代码、链接、署名与日期。
README.md: 说明样本来源、重跑步骤和指标局限。

[PROTOCOL]: Update this header on change, then check AGENTS.md
