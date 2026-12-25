# Sip 网页剪藏对照

共 31 个域名的 183 个公开网页。首批 153 页覆盖 24 个域名。93 页技术文档、41 篇博客、7 个目录和 4 份 Vue 渲染后快照，另有 8 篇长文。主机不同不代表模板独立。137 页用于调试。Django、Next.js、Docker、Bookdown 的 16 页用于留出检查，不含作者或首发日期标注。另加 30 页旧式网页、图文和整本长文，记为 supplement。这组参与了整页裸代码的调试。仅纳入能取得完整快照且范围可核对的样本。请求失败、跳转重复、依赖脚本未加载的空白页没有计入。

## 实验设计

- old 用提交 d2ba6d1574ab7dc0bb515f3d778902e0e66b2188 的扩展导出器，经过当前内核兼容路径。未重建旧版应用。
- sip 使用当前扩展和支持 scopedClipV1 的桌面端。没有明确范围时沿用旧的整页提取。
- plus 运行 Webxtract 0.0.6 的 text、html、markdown 三种输出。仅当扩展未圈定正文且候选文章置信度至少 0.8、Markdown 非空时替换正文。作者和首发时间只补空值。此策略只用于实验。
- wx 将同一份 HTML 直接交给 Webxtract，使用其 Markdown 和元数据。四组共用剪藏写入路径。评测依赖不进入扩展或桌面安装包。

在隔离 Chromium 中禁用站点脚本并阻止外部加载。每份快照用同一网址回放。Rust 每组在独立临时书库中写入并回读 Markdown。禁用图片下载。仅独立的点击测试使用扩展服务和回环 HTTP。原始 HTML、临时令牌、生成的文章和本机路径不提交。

## 重跑

在仓库根目录执行。准备好 CHROME 指向 Chromium 可执行文件，SNAPSHOTS 指向包含清单所列各个 id.html 的目录。快照默认核对 SHA-256。重新采集时按清单网址保存响应原始字节，rendered 保存页面渲染后的 DOM，更新摘要前先复核标注。旧基线提交必须在本地。需要 Node 24、Rust 项目依赖和 Python Playwright。

```sh
set -eu
dir="$(mktemp -d)"
ln -s "$SNAPSHOTS" "$dir/pages"
ext=extensions/sip-extension
(cd "$ext" && npm ci && npm run build:chrome)
(cd "$ext/tests/clip-benchmark" && npm ci --ignore-scripts && CHROME="$CHROME" node replay.mjs "$dir")
export SIP_USE_KEYCHAIN=false
for arm in old sip plus wx; do
  SIP_DATA_DIR="$(mktemp -d)" SUBCAST_DATA_DIR="$(mktemp -d)" SIP_CLIP_REPLAY="$dir/$arm" \
    cargo test --manifest-path ext/sip-native/Cargo.toml --lib --locked -- \
    --ignored --exact web_clipper::clip_replay::replay_saved_clips
done
(cd "$ext/tests/clip-benchmark" && node score.mjs "$dir")
SIP_DATA_DIR="$(mktemp -d)" SUBCAST_DATA_DIR="$(mktemp -d)" SIP_CLIP_REPLAY="$dir" \
  SIP_MV3_E2E_PYTHON="$(command -v python3)" SIP_EXT_EVIDENCE="$dir/shots" \
  cargo test --manifest-path ext/sip-native/Cargo.toml --lib --locked -- \
  --exact browser_reading::integration::extension_clip_roundtrip --nocapture
```

## 判读

正文按每页指定的 DOM 范围去掉导航、侧栏等元素，NFKC 规范化后去空白和格式字符。均匀取最多 80 个长度为 32 的 UTF-16 片段。对照落盘 Markdown 渲染后的文本，每页等权。新增内容不会扣分。看 results.json 的 nav 时须复核同名同地址的链接，旁注和署名也会命中。links 只检查长度至少为 3 的去重链接文字。

代码按 pre 原文匹配，统一换行并去首尾空白，重复块按次数计数。此项按块加权。作者、首发日期各有 39 页对照。标签部分参考页面自身结构，不是独立盲测。另有 10 页只标更新时间。点击耗时含浏览器操作和回环响应，不含图片下载、网页加载和桌面渲染。未覆盖登录态、实际浏览器配置、全部图片与公式保真。

## 2026-12-24 结果

|组别|正文片段覆盖|代码匹配 / 2627|作者 / 39|首发 / 39|误用更新 / 10|
|---|---:|---:|---:|---:|---:|
|old|87.06%|1937|2|0|0|
|sip|95.93%|2753|39|37|0|
|plus|95.76%|2805|39|39|10|
|wx|86.06%|2524|30|39|10|

plus 替换 38 页。与 sip 相比，16 页正文覆盖增加，10 页降低。4 本整本长文平均从 100% 降为 38.48%。预格式块净增 52 个，其中 W3C HTML 4 文档贡献 45 个。pre 也包含排版文本。此值不等于程序示例数量。

首批 153 页的 sip 和 plus 分别为 96.54% 和 97.10%，预格式块为 2600 和 2599 个。留出集均为 97.44%，代码均为 245/246。追测 30 页分别为 92.81% 和 88.89%，预格式块为 153 和 206 个。分组只比较相同输入。整页替换和自动补日期未达到保真要求。暂不随包分发 Webxtract。
