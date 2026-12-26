# Sip 第三方声明 / Third-party notices

Copyright © 2026 向阳乔木。Sip 自有代码按 [AGPL-3.0-only](LICENSE) 授权。下列组件与内容保留原许可。Sip’s source license does not relicense third-party code, books, typefaces, artwork, services or user content.

## 应用与阅读引擎

- [Native Shell](https://github.com/longbridge/nsh) 提供宿主与原生组件。Rust 版本见 [Cargo.lock](ext/sip-native/Cargo.lock)，原生模块见 [nsh.lock](nsh.lock)。
- [markdown-rs](https://github.com/wooorm/markdown-rs) 为学习助理解析 Markdown 笔记与网页剪藏。用 [unicode-segmentation](https://github.com/unicode-rs/unicode-segmentation) 识别句子。见 [两库及 unicode-id 的 MIT 许可](licenses/markdown-MIT.txt)。
- [OAR for Rust](https://github.com/botiverse/oar-rs/tree/b031cf7fa07dbc8342b21dfe6f4a868e39ec7970) 提供本机 CLI 探测、会话和进程管理、文本通信与 Codex 生图通信。Copyright 2026 Botiverse。Sip 内嵌本机客户端子集，调整了构建清单和 Windows 创建进程时的控制台标志。见 [Apache 2.0 许可](licenses/pdfjs-Apache-2.0.txt) 和 [上游声明](licenses/oar-NOTICE.txt)。
- [SubCast 04af3af](https://github.com/joeseesun/subcast/tree/04af3af12764cc13dba8cc901d5ee5a9df2b1f41) 提供 subcast-core 和词典。核心库使用 AGPL-3.0-only，构建时读取相邻仓库。
- [乔木阅读器 44c04ed](https://github.com/joeseesun/qiaomu-reader/tree/44c04ed3c501ffc5616e184530d0574174e9b4b9) 提供 PDF 资源、查词、主题及 Kindle 转换模块。保留 [GPL-3.0-only](licenses/reader-GPL-3.0.txt)、[Elton Reader](licenses/elton-reader-MIT.txt) 与 [Lyceum](licenses/lyceum-MIT.txt) 声明。Sip 自行接入 WKWebView，沿用上游对 PDF 文本标点的修补，并在阅读页面标记 Calibre 空段。
- Foliate.js、Marked、xmldom、PostCSS 见[阅读引擎许可](licenses/book-engine.txt)。JSZip、pako 等见[压缩组件许可](licenses/zip.txt)。PDF.js 见 [Apache 2.0](licenses/pdfjs-Apache-2.0.txt) 和 [CMap、JBIG2、OpenJPEG、QCMS 声明](licenses/pdfjs-data.txt)。
- [KaTeX](https://github.com/KaTeX/KaTeX)（[MIT 许可](licenses/book-engine.txt)）离线用于 PDF 双语重排与数学公式的 MathML 渲染。
- PDF 精读交互设计（公式保护、跨页续段归并、文档术语表、智能批注候选、批判剖析与受管 Markdown 区块）参考了 [PaperRead](https://github.com/YuriyLin/PaperRead)（MIT 许可）的开源思路，未直接拷贝其代码。
- [Joka 197c1fc](https://github.com/joeseesun/joka/tree/197c1fc65b9122d73fca1409db4b3b77f7887150) 的画布与主题用于金句海报。保留 [Joka](licenses/joka-MIT.txt) 和 [uqr](licenses/uqr-MIT.txt) 的 MIT 许可。Sip 调整了文字、标志和模板组合。
- 本地转写动态库来自 transcribe.cpp 0.6.0（macOS arm64 与 Windows x64 cpu-vulkan 运行时均按需下载）。见 [transcribe.cpp、ggml、Silero VAD 和 miniz 声明](ext/sip-native/assets/transcribe-macos-arm64/NOTICES.txt)。模型权重另行下载，适用各自的模型条款。

## 字体和内容

- 使用指南的五幅插画由 AI 生成。英文试听是原创示例，用 [Kokoro v1.1-zh](https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh) 的 Sol 声音离线合成。应用仅附带试听音频，不附带合成模型。示例资讯和问答为演示文本。

字体子集与字体文件适用 [SIL Open Font License 1.1](ext/sip-native/assets/fonts/zhuque-OFL.txt)。以下版权信息与该许可正文一并适用。

| 字体 | 版权 |
| --- | --- |
| [霞鹜文楷](https://github.com/lxgw/LxgwWenKai) | Copyright 2021–2025 LXGW, Copyright 2020 The Klee Project Authors |
| [Noto Sans CJK SC 与 Noto Serif SC](https://github.com/notofonts/noto-cjk) | © 2014–2021 and 2017–2024 Adobe |
| [得意黑](https://github.com/atelier-anchor/smiley-sans) | Copyright © 2022–2024 atelierAnchor |
| [朱雀仿宋](https://github.com/TrionesType/zhuque) | Copyright 2023 JadeFoci |

- 字体管理的三幅字样由 [源样明体](https://github.com/ButTaiwan/genyo-font)、[源样黑体](https://github.com/ButTaiwan/genyog-font) 和 [源泉圆体](https://github.com/ButTaiwan/gensen-font) 的 TC Regular 字体排印。字体出自 ButTaiwan，采用 SIL Open Font License 1.1。用户可按需下载完整字体。更多项目见 [OSFCC 中文开源字体集](https://drxie.github.io/OSFCC/)。
- 6 本 EPUB 来自 Project Gutenberg，书内保留原声明。见[版本与校验值](ext/sip-native/assets/starter-books/editions.json)及[封面来源与许可](ext/sip-native/assets/starter-books/covers/catalog.json)。各地版权期限不同，请按所在地规定使用。
- 原有中文博客目录由 [Tim Qian 等人的列表](https://github.com/timqian/chinese-independent-blogs/tree/4fbded82114fc10f16770d53f287e3af951678cd) 筛选整理，保留 [MIT 许可](licenses/blogs-MIT.txt)。文章由各站点提供。
- 新增订阅索引参考 [TelaRead](https://telaread.com/discover/blogs)、HN Popular Blogs 2025、[BestBlogs](https://github.com/ginobefun/BestBlogs)、[engineering-blogs](https://github.com/kilimchoi/engineering-blogs)、[awesome-tech-rss](https://github.com/tuan3w/awesome-tech-rss) 和 [awesome-rss-feeds](https://github.com/plenaryapp/awesome-rss-feeds)。本次补充参考 [BestBlogs 2026-12-26 的公开 OPML](https://github.com/ginobefun/BestBlogs/tree/af6d260d53fc66175fabb48dbdca3850095c5c5d/opml) 和[官方 RSS](https://github.com/ginobefun/BestBlogs#7-订阅-bestblogs-的-rss)。Sip 收录公开订阅地址，另写中文简介。内容与品牌权利归各发布者。
- 示例书目取自 [Hacker Books 中文站](https://github.com/joeseesun/hackerbooks-cn) 的 6 条书目信息和统计值。仓库不包含完整数据快照、相关封面或 Hacker News 书评。
- 词卡与生词闪卡的单词插画、英美发音、例句朗读及词条辨析数据来自 [词光 · Word Atlas](https://github.com/designfuchen/word-atlas)，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 授权，署名 `Word Atlas contributors — CC BY 4.0`。Sip 通过自有静态镜像按需缓存并用于离线词典的富媒体增强，未修改原始音画内容。
- AI 讲解视频内置的 4 首氛围背景配乐（`Almost Bliss`、`Vibing Over Venus`、`Dreams Become Real`、`Beauty Flow`）由 Kevin MacLeod ([incompetech.com](https://incompetech.com)) 创作，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 授权，保留原作者署名并经 48 秒循环剪辑与响度平衡处理。
- Kindle 邮件推送的 EPUB 章节/编码预检与微信读书个人传书网页协议（独立 Rust 实现，不含外部工具）参考了开源项目 `heartleo/zlib` 的 MIT 许可设计。
- README 的工作区与伴读截图来自 [Sip 官网](https://github.com/joeseesun/sip-website)，海报样张取自 [JokaThemes.ts](src/components/JokaThemes.ts)。项目名称和图标不表示对衍生产品的背书。
