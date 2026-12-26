<p align="center">
  <img src="assets/sip-logo.png" width="88" alt="Sip 细品">
</p>
<h1 align="center">Sip · 细品</h1>
<p align="center">
  <strong>把 RSS、播客、视频、社交动态与电子书，收进同一张书桌。</strong><br>
  像读书一样读播客与长文 · 原生双语精读 · 可溯源 AI 伴读 · 知识卡片与讲解视频
</p>
<p align="center">
  <sub>Read a podcast like a book. Native bilingual reading, source-cited AI companion, illustrated cards &amp; explainer videos — built with Rust and Native Shell.</sub>
</p>
<p align="center">
  <a href="https://sip.qiaomu.ai/"><strong>官网 · Website</strong></a>　·　
  <!-- sip:version --><a href="https://github.com/joeseesun/sip/releases/tag/v0.5.6">v0.5.6</a><!-- /sip:version -->　·　
  <a href="#feeds">订阅源</a>　·　
  <a href="#features">核心能力</a>　·　
  <a href="#tour">功能导览</a>　·　
  <a href="#english">English</a>　·　
  <a href="#从源码运行">从源码运行</a>　·　
  <a href="https://github.com/joeseesun/sip/issues">反馈</a>　·　
  <a href="#support">关注与打赏</a>　·　
  <a href="#thanks">致谢</a>
</p>
<p align="center">
  <strong>下载 · Download</strong>　
  <a href="https://github.com/joeseesun/sip/releases/download/v0.5.6/Sip-macos-arm64.dmg"><strong>macOS Apple Silicon ↓</strong></a>　·　
  <a href="https://github.com/joeseesun/sip/releases/download/v0.5.6/Sip-macos-x86_64.dmg"><strong>macOS Intel ↓</strong></a>　·　
  <a href="https://sip.qiaomu.ai/download/#windows"><strong>Windows x64 ↓</strong></a>　·　
  <a href="https://sip.qiaomu.ai/download/#linux"><strong>Linux x64 预览版 ↓</strong></a>　·　
  <a href="https://sip.qiaomu.ai/download/#homebrew"><strong>Homebrew</strong></a>
</p>

<p align="center">
  <img src="docs/images/hero-workspace.webp" width="100%" alt="Sip 三栏双语精读工作台：左侧多模态订阅，中间双语长文 The Organizational AI Gap，右侧 AI 对话内嵌可缩放思维导图 Artifact">
</p>

<!-- sip:notes -->

[更新记录 · Release notes · v0.5.6](https://github.com/joeseesun/sip/releases/tag/v0.5.6) · [安装包校验 · SHA-256](https://github.com/joeseesun/sip/releases/tag/v0.5.6)

<!-- /sip:notes -->

<a id="feeds"></a>
<details>
<summary><strong>按需订阅 RSS</strong> · 展开查看几个例子</summary>

打开 **探索发现**，搜索刊名，或复制下方链接地址粘贴到搜索框。先预览最近几篇，喜欢再订阅。浏览目录不会改变你的订阅列表。

| 想读什么 | 可单独订阅的 RSS |
| --- | --- |
| 每天看看 AI 动态 | [BestBlogs AI 早报](https://bestblogs.dev/zh/feeds/rss/daily-brief) |
| 周末回顾技术长文 | [BestBlogs 精选周刊](https://bestblogs.dev/zh/feeds/rss/newsletter) |
| 看工程团队怎么做 AI 产品 | [Anthropic Engineering](https://api.bestblogs.dev/feed/anthropic-engineering) · [Cursor Blog](https://api.bestblogs.dev/feed/cursor-blog) |
| 整理阅读笔记 | [Obsidian Blog](https://obsidian.md/feed.xml) · [Forte Labs](https://fortelabs.com/feed/) |

还想找别的主题，可以浏览 [BestBlogs 的公开目录](https://github.com/ginobefun/BestBlogs/tree/main/opml)，挑一条感兴趣的地址即可。

</details>

## 用学习助理回到原句练习，顺着兴趣继续读

- **换个书库继续学**。剪藏文件夹开启写回后，原句、批注和译文会一起写进 Markdown。把文件放进另一台电脑的书库，复习时仍能看到自己的译文。老剪藏在下次写回时补上已有译文。
- **复习原句**。在学习助理的「今日建议」里遇到复习卡时，可以回顾之前保存的划线。题卡出现在最新的对话下方。先写下自己的理解，卡住了可以点「看译文提示」。提示来自保存的译文。点「核对原句」再看原文和批注。长划线可以点「展开摘录」读完原句和译文。看完出处返回，题卡会保留你的作答。填错百分比时能看到相差几个百分点，点「再试一次」不改变复习时间。
- **再想一步**。填对 60% 后，助理会追问它的基数。写下自己的理解，点「帮我看看」，也可以留空直接「换个场景」。原句在本地正文里能唯一定位时，点回答旁的「看前后文」核对依据。
- **带着问题读**。输入「今日建议」，助理从文章、剪藏和 Markdown 笔记中挑一句原文。刚导入本地笔记时，即使还没填写偏好，也能从完整的句子开始读。遇到百分比、因果、限制、比较、适用条件或并列作用，会给一个具体问题。点「从这段读起」直达高亮处。只有摘要时可以打开全文。
- **有五分钟就读一段**。输入「我只有五分钟」，从书库选一条内容。时间不够读完时，优先挑有原句、可续读或符合兴趣的内容。点「从这段读起」直接看到上下文。试读六本内置书时，助理也会给出开篇问题。限时选读无需配置模型。
- **接着聊**。看到浅色的下一句建议，按 Tab 填入，改好再发送。直接输入会放弃建议。在助理头像旁可切换同伴、修改名字、选择本地头像，或单独调整每位助理的回复篇幅与语气。
- **顺着原句追问**。已连接模型时，点「顺着聊聊」。提问时原句会留在问题上方。助理用界面语言简短回答，再留一个值得核对的问题。点回答下方的「回到原文」查看上下文。输入框里没发出的草稿会保留。
- **中断后接着问**。停止回答或网络中断后，已显示的文字留在当前会话里。点「重新回答」带上原句或作答再问一次。普通问题可以放回输入框编辑。如果框里已有草稿，可直接复制原问题。
- **对照两段原文**。输入「找个不同观点」，从划线和读过的文章中挑两段讨论同一问题的原文。点任意一段回到出处，比较研究对象、条件和结果。材料不足时，助理会告诉你。
- **记住查词方式**。在设置里搜「双击查词」，选离线查词、极速翻译或 AI 语境。下次双击电子书里的单词就用这个选项。浮卡里的切换也会同步到设置。
- **慢慢读长回答**。电子书伴读里上翻可暂停跟随。点会话栏右边的向上箭头看问题，向下箭头回到最新回答。
- **顺着兴趣读下一篇**。在今日建议或五分钟选读里，点文章的心形「多看这类」。如果书库里有另一篇未读文章也写到了这段话的主题，原卡下方会直接显示原句和出处。比如读到候鸟，点「接着读『沿海湿地』」就能跳到另一篇讲潮水和觅食的段落。已连接模型时，点「对读两段」看看第二篇补充了什么。两篇都能单独看前后文、回原文。点「少推这类」减少相似推荐。在「偏好与提醒」里也可以写下主题、设置安静时段。

## 用乔木剪藏保存网页和 X 书签

1. 在同一台电脑上打开 Sip 0.4.1 或更高版本，安装或更新 [乔木剪藏](https://chromewebstore.google.com/detail/jniolfihillilkoajpnonlbkhfkiicoo) 至 1.20.0 或更高版本。若商店仍显示旧版，请等待新版上线。
2. 在扩展设置中找到「Sip · 细品」，确认已配对，开启 X 书签同步。
3. 在 X 点击收藏，看到保存提示后，在 Sip 中查看书签。也可以把网页和划线送入 Sip。关闭同步可停止后续自动保存。

<a id="features"></a>

## 核心能力全景

Sip 是一款基于 **Native Shell（NSH 0.11.1）+ Rust** 的原生桌面 AI 信息学习客户端，把碎片化的资讯、音视频、社交动态、长文与大部头电子书统一为可精读、可回溯、可沉淀的长期知识库。

| 板块 | 核心能力 |
| --- | --- |
| **今日细品与探索发现** | 每日 3+10 杂志简报（3 篇必精读 + 10 条事件聚类速览 + 旧知回温）、往期合订本、播客化自然口播早报与常驻迷你播控条；在「探索发现」按作者、节目或主题搜索，或[按需订阅 RSS](#feeds)。 |
| **全模态订阅与剪藏** | RSS / Atom / OPML、14+ 社交连接器（X 含书签与长文 / 微博 / 即刻 / 知乎 / Bluesky / Reddit / GitHub / Substack / Mastodon / V2EX / Threads / B 站 / YouTube）、Hacker News 双核精读、Obsidian 本地 Markdown 仓库、三层网页正文抽取与 Jot 风格 `⌥⌘O` 全局静默剪藏。 |
| **播客与视频精听** | Apple Podcasts / YouTube / B 站 / TED / 本地音视频直拖转写；本机离线（Qwen3-ASR / Cohere，可暂停续转）+ 云端转写 + 社区共享字幕；画面内可点词双语字幕、行内跟读教练条（Shadowing 声纹逐词评分）、自选伴读标签与原生 A4 PDF 导出。 |
| **电子书与 PDF 精读** | 支持 EPUB / PDF / MOBI / AZW3 / CBZ / TXT / MD；内置 6 本公版书离线可读；PDF「原文 · 对照 · 重排 · 译文」四视图、对象级深色配色（保留原色图片）、无损批注 PDF 增量导出与本地版面模型；EPUB 整章内联双语、声文同步、微信读书、Calibre 与 Kindle / KOReader 无线双向同步。 |
| **双语阅读与英语精进** | 6 引擎免费翻译（智能切换 / Edge / Google / Google2 / Yandex / DeepL）+ 语境 AI 翻译；8 级难词高亮、长难句语法剖析、词光（Word Atlas）512px 插画词典与英美真人发音、FSRS 闪卡 + 拼写练习 + AnkiConnect。 |
| **AI 创作、云同步与 MCP** | `[S1]` 原文溯源伴读、思维导图 / SVG / HTML / 信息图交互 Artifact、对话生图、5 种比例小红书风知识卡片、纯客户端 1080p AI 讲解视频；9 大 AI 场景独立路由（支持复用本机 Claude / Codex / Kimi / Qwen / Antigravity CLI Agent）；48 款 Joka 金句海报；云盘文件夹与 WebDAV 互通 7 大数据域云同步；内嵌本机 MCP Server。 |

<a id="tour"></a>

## 功能深度导览

### 今日细品 · 每日 3+10 杂志简报与播客早报

每天打开 Sip，不用在数百个红点里焦虑。「今日细品」会结合你的本机阅读画像与信息流排序引擎，编排 **3 篇必精读 + 10 条事件聚类速览** 与旧知回温，并支持翻阅往期合订本。

- 在速览里点「多看这类内容」或「减少推荐」，下次选文会参考你最后的选择。批量标记已读、快速划过不会让相似内容获得更高权重。取消收藏也会移除这项收藏带来的加分。
- 简报在本机匹配阅读偏好。公共来源仅选近两周内有明确日期的文章，个人订阅保留未读内容。开启 AI 编排后，会把候选文章的标题、摘要片段和来源等信息交给你选择的模型，编排请求不再另附近期已读清单。
- 本期和往期会优先显示已有的中文。仍缺中文的标题和摘要会在后台补译。网络恢复后，点「补译中文」即可重试，已读状态和选文顺序不变。
- **听早报 · 播客化口播**：一键把当天简报合成为自然口播串讲稿；全局常驻迷你播控条支持切页不断播、声文同步高亮卡片、实时画报模式与一键下载完整早报音频。
- **视频早报制片**：可把当日早报进一步生成带配音、封面与章节导览的短视频早报。
- **零等待静默预热**：在阅读某篇文章停留 800ms 后，后台自动预取列表下 2 篇全文与首屏双语译文，按 `J` 切篇秒开、双语秒出。

<p align="center">
  <img src="docs/images/daily-briefing.webp" width="100%" alt="今日细品每日 3+10 杂志简报界面：含往期翻期、听早报胶囊、精读进度与 1+2 非对称头版卡片">
</p>

**多选保存伴读笔记**　阅读文章、电子书或收听节目时，点伴读回答下方「存笔记」旁的箭头，选「多选存为笔记…」。勾选问答后，可合并存为一篇、逐条保存，或用 AI 提炼成篇。

### 播客与视频精听 · 像读书一样读音视频

选中任意一句双语字幕即可回听原声，遇到生词原地查词并连同原句与时间戳一起收藏。

- **多平台与本地视听**：原生接入 Apple Podcasts、YouTube（官方无边框播放器 + 三级流容灾）、B 站（扫码登录、关注导入、官方/AI 字幕与原声转写）、TED（官方英中双语字幕直取与片单导入），以及直接拖入本地音视频文件托管转写。
- **离线与云端双轨转写**：默认集成 Qwen3-ASR，支持 Apple Silicon Mac 与 Windows x64 按需启用 Cohere 离线转写（Windows 提供 Vulkan / CPU 加速与自动回退，可暂停与继续）、云端转写及社区共享字幕，字幕覆盖前自动保留上一版快照。
- **画面内字幕与跟读教练**：视频画面内叠加可点词双语字幕（3 套场景预设、中/英 6 色独立配色），点词查词自动冻结当前句并暂停播放；内置行内跟读教练条（Shadowing），结合本地或云端 ASR 实时声纹与逐词评分。
- **听播客时跟读**　左右分栏时，有时间轴的音频会在播放器下方显示当前句。点当前句重听，点「下一句」跳转。空间不足时优先保留当前句。用倍速旁的字幕按钮可单独开关。
- **伴读标签**　字幕和问答固定。点标签旁的箭头，自选精读、卡片和导读。按 `T` 切换时间戳，也可以进入专注模式或按句朗读。

<p align="center">
  <img src="docs/images/media-studio.webp" width="100%" alt="Lex Fridman Podcast 视频精听工作台：画面内叠加双语字幕，右侧同步高亮带时间戳的双语逐字稿">
</p>

### 全模态信息源、社交动态与全局剪藏

把分散在网页、社群、博客、播客和本地笔记库的信息，汇总到同一套可检索、可分组的订阅整理台。

- **探索发现** 支持按主题浏览乔木精选、微信公众号、独立博客与通讯、播客和视频频道。也可以从 TED 演讲、Hacker Books 和 Project Gutenberg 选下一篇阅读材料。
- **Pinterest 图库** 打开「探索发现 → Pinterest 图库」，或在「设置 → 社交平台 → Pinterest」点「精选图库」。在搜索框左侧选择 Pinterest，可搜图片、作者或画板。输入 `@用户名` 直接搜作者。清空关键词返回图库。粘贴公开主页或画板链接即可预览和订阅。点击图片放大，左右键翻页。登录后，图库和账号设置会自动读取画板列表。点「导入我的画板」，筛选并勾选，再点「同步所选」。已订阅画板自动跳过。失败项保留勾选。仅公开画板通过订阅源更新。若列表不全，可刷新或粘贴公开链接。退出会清除本机会话和候选列表，保留已订阅的公开源。
- **14+ 社交连接器与双视图**：支持 X（Cookie 直连 + 官方 API v2、X Article 长文、书签同步与外链归档）、微博、即刻、知乎、Bluesky、Reddit、GitHub、Substack、Mastodon、V2EX、Threads 等；提供三栏精读与纸感卡片流双视图切换，以及防盗链图片/Range 视频代理。
- **Hacker News 双核精读**：默认自动抽取原文正文，平级切换「讨论速读」（要点/分歧/观点与本机 AI 总结）和「评论区」（进入双语/中文模式自动批量翻译评论）。
- **三层网页正文抽取 & 全局剪藏**：站点特化提取（微信/GitHub/Substack/arXiv）+ 纯 Rust `dom_smoothie` + macOS 离屏 WKWebView 内嵌 Defuddle 兜底；文章外链右键一键抓取为图文 Markdown（配图本地化）；在任意应用复制链接或段落后按全局快捷键（默认 `⌥⌘O`，可自定义），Sip 在后台时，桌面右上角会显示剪藏进度和结果。Mac 接多块屏幕时，提示显示在按键时鼠标所在的屏幕上。
- **Obsidian 本地文件夹 & 订阅整理台**：支持订阅多个 Obsidian 仓库或 Markdown 目录（默认只读、按需写回），并在跨模态订阅整理台中按 24h 新增/高频未读/异常沉寂批量筛查、移组、静默与撤销退订。

<p align="center">
  <img src="docs/images/discover.webp" width="100%" alt="书店式探索发现界面：顶部统一搜索与范围选择器，展示 TED 最新演讲、乔木精选栏目与跨平台主题订阅包">
</p>

### 电子书与 PDF 出版级精读

拖入电子书或文件夹即可阅读，随附 **6 本公版书（含《道德经》与 *Alice in Wonderland*）零配置离线可读**。

- **PDF 深度精读引擎**：支持「原文 · 对照 · 重排 · 译文」四视图、对象级深色/纸张配色（保留 RGB 图片原色）、24 页 LRU 缓存与零白屏缩放、文内引用悬停预览与返回原处、`Option` 框选图表批注、`⌘Z` 撤销，以及兼容 macOS 预览的无损批注 PDF 增量导出；支持按需下载 67MB 本地 `PP-DocLayoutV3` 版面分析模型。
- **EPUB / TXT 整章内联双语与原地词卡**：顶栏一键切换「双语」（快捷键 `T`），双击英文单词或虚线生词原地弹出轻词卡（离线词典秒查、收生词、翻译、一键存双语划线），不打断阅读心流。
- **生态与硬件打通**：支持 EPUB3 Media Overlays 与本地有声书声文同步（Read-Along）、豆瓣 / Google Books / Open Library 多源元数据刮削、微信读书逐书同步与热门划线、Calibre `metadata.db` 导入，以及 Kindle / KOReader 无线传书与进度/划线双向同步。

<p align="center">
  <img src="docs/images/ebook-reader.webp" width="100%" alt="Jekyll and Hyde EPUB 内联双语阅读器，右侧 AI 伴读栏提供提炼要点、生成思维导图、交互图解与讲解视频入口">
</p>

### AI 伴读、图文卡片与 1080p 讲解视频

**用语音提问。** 在学习助理、练习题或文章、电子书、播客和视频的伴读框里，点麦克风开始，点 ✓ 完成。也可按住说话，松开结束。文字会填入光标处，选中文字时只替换选区。可以先修改，确认后再发。转写期间继续打字时，点 ✓ 才插入识别结果。

桌面端每次可说两分钟。首次使用请允许麦克风访问。在语音设置里可下载本机模型，也可选用云服务。本机模式下录音留在设备上。选用云端时，会先显示服务名称，确认后该服务才会收到完成的录音。

- **可溯源 AI 伴读与交互 Artifact**：回答内置 `[S1]` 原文编号点击回跳脉冲高亮、`<think>` 推理过程自动折叠、行首 `/` 斜杠快捷指令、20 条自定义 Prompt；内联生成可全屏缩放拖拽的 **离线思维导图、SVG、HTML 沙盒、AntV 信息图** 与对话生图。
- **多比例图文知识卡片**：把长文、社交动态、电子书或播客一键提炼为 **3:4 / 4:5 / 1:1 / 16:9 / 9:16** 多页小红书风知识卡片，支持多款版式、自定义页脚品牌、全屏灯箱预览与批量 PNG 导出。
- **纯客户端 AI 讲解视频**：内置 6 套大师色板、Vox 原文真迹微距镜头、TTS 配音与程序化转场音效、4 套氛围 BGM 自动 Ducking 混音，输出 1080p MP4 和发布素材包。macOS 支持原生分镜和 WebKit 自由舞台，Windows 使用 WebView2 自由舞台与 FFmpeg。
- **灵活模型路由与 AI 阅读记忆**：支持 9 大 AI 场景独立分配服务商、模型与推理档位；可直接复用本机已配置的 **Claude Code / Codex / Kimi / Qwen / Antigravity CLI Agent**，或连接 ChatGPT OAuth、DeepSeek、OpenRouter、Gemini、火山方舟、硅基流动与 Ollama。内置双模式 `MEMORY.md` 可视化阅读记忆编辑器，让推荐和伴读越用越懂你。

<p align="center">
  <img src="docs/images/ai-cards.webp" width="100%" alt="Lex Fridman Podcast 双语标题与 8 页远山墨韵图文知识卡片预览，支持换风格、全屏预览与批量导出 PNG">
</p>

### 双语精进、知识本与 48 款金句海报

「知识本」把散落在文章、播客、视频、电子书与微信读书里的 **笔记金句、生词本与学习统计** 收拢为一处，并配合「随机漫步」与「主动记忆闪电」反复激活旧知。

- **高速多引擎翻译与长难句**：支持 **智能切换 / 微软 Edge / Google / Google2 / Yandex / DeepL 免费** 引擎（批量并发与 5 分钟端点熔断冷却）及语境 AI 翻译；可设双语顺序（`原文在上` / `中文在上`）与 4 套排印样式。英文精读自动标注 8 级难词并支持一键长难句语法剖析（主干 / 意群 / 从句 / 难点）。
- **词光（Word Atlas）与 FSRS 复习**：内嵌预编译 SQLite 只读词典实现亚毫秒离线查词，联动词光 512px 插画、英美真人音频、搭配与词族辨析；支持 FSRS 闪卡复习、合一式字母方框拼写练习，以及一键同步 AnkiConnect。
- **记忆闪电与全局搜索**　阅读时点「记忆闪电」可回听播客原声，或带上旧摘录向 AI 提问。按 `⌘K` 查文章、划线、书籍和节目。搜索会先展示本地命中，再分批补齐其他来源。某个来源失败时，点「重试」只补查失败项。

<p align="center">
  <img src="docs/images/vocab-atlas.webp" width="100%" alt="知识本生词本 FSRS 闪卡界面，展示词光插画、英美真人发音、B2 职场标签与语境原句">
</p>

- **48 款 Joka 金句海报工坊**：精选 / 纸张 / 光影 / 创意四组共 48 款离线渲染排版，内嵌霞鹜文楷并支持按需缓存思源宋体、思源黑体、朱雀仿宋与得意黑，一键复制图片或导出高清 PNG。

<p align="center">
  <img src="docs/images/poster-verse.webp" width="23.5%" alt="山水竖笺 · 朱雀仿宋竖排金句海报">
  <img src="docs/images/poster-vermilion.webp" width="23.5%" alt="朱砂漆红 · 思源宋体金句海报">
  <img src="docs/images/poster-ticket.webp" width="23.5%" alt="文艺票根 · 双语播客金句海报">
  <img src="docs/images/poster-forest.webp" width="23.5%" alt="墨绿书房 · 道德经金句海报">
</p>

### 跨模态学习统计、五套主题、全站云同步与本机 MCP

- **知识食谱与学习生物钟**：自动把播客视频、电子书、文章博客、社交动态与生词复习汇成一份学习时间账本，展示沉浸时长、高频内容源、24 小时学习生物钟与 AI 学习画像。
- **原生质感与多语言**：内置 **霜银琥珀 / 素纸纯墨 / 云石深靛 / 骨瓷朱印 / 雨霁天青** 5 套四字明暗主题（严格零左竖线与零悬停抖动），支持 **简体中文 / English / 繁體中文 / 日本語** 界面即时切换。
- **全站多端云同步**：同时支持免密码本机云盘文件夹（iCloud / OneDrive / 坚果云本地盘）与 RFC 4918 WebDAV（格式 100% 互通），覆盖电子书、订阅分组、音视频节目、已读收藏、跨模态金句、生词本与 AI 阅读记忆 7 大数据域并支持按需开关。
- **内嵌本机 MCP Server**：监听 `127.0.0.1:41937/mcp`（Streamable HTTP JSON-RPC 2.0，读写 Bearer 令牌分离），方便 Claude Code / Codex / Cursor 等工具直接检索与整理你的个人阅读资产。

<p align="center">
  <img src="docs/images/learning-stats.webp" width="100%" alt="跨模态学习统计界面：展示沉浸总时长、知识食谱多模态配比、时间投入排行与 24 小时学习生物钟">
</p>

## 安装与第一次打开

**Homebrew 安装（macOS 14+）**　终端运行以下命令，自动选择 Apple Silicon 或 Intel 安装包。已从 DMG 安装的用户可直接在 Sip 内更新。

```sh
brew install --cask joeseesun/tap/sip
```

- **macOS（推荐，macOS 14+）**：在「关于本机」查看芯片类型，M 系列选 [Apple Silicon](https://github.com/joeseesun/sip/releases/download/v0.5.6/Sip-macos-arm64.dmg)，Intel 处理器选 [Intel](https://github.com/joeseesun/sip/releases/download/v0.5.6/Sip-macos-x86_64.dmg)。打开 DMG，把 Sip 拖进「应用程序」。安装包已完成 Developer ID 签名与 Apple 公证。
- **Windows（x86_64）**：前往 [Windows 下载页](https://sip.qiaomu.ai/download/#windows) 核对 SHA-256 并下载 `Sip-*-windows-x86_64.zip`，退出旧版后将整个压缩包解压到新目录，打开 `Sip.exe`。自 0.4.7 起可在「设置 → 关于与更新」手动检查新版。
- **Linux x64 预览版**　[下载 tar.gz 并核对 SHA-256](https://sip.qiaomu.ai/download/#linux)。在 Ubuntu 24.04 x64 上验证了启动和剪藏接口。需要 GTK 4 和 WebKitGTK 6.0。解压后进入 `Sip` 目录执行 `./Sip`。Windows 和 Linux 用户请手动下载新版本。macOS 专属的讲解视频渲染等功能在其他系统上不可用。
<!-- sip:appimage -->

- **Linux x64 AppImage** · [下载 · Download](https://github.com/joeseesun/sip/releases/download/v0.5.6/Sip-0.5.6-linux-x86_64.AppImage) · [SHA-256](https://github.com/joeseesun/sip/releases/download/v0.5.6/Sip-0.5.6-linux-x86_64.AppImage.sha256)

<!-- /sip:appimage -->
- **零配置上手**：首次打开即可在「今日细品」体验离线 **「初见细品」** 30 秒高光示例，或在「电子书架」离线阅读随附的 **6 本公版书**（无需配置 AI Key）。需要离线语音转写时再按需下载模型。

<details>
<summary>核对安装包 SHA-256 与自动更新</summary>

在下载目录运行对应命令，与 [GitHub Releases](https://github.com/joeseesun/sip/releases) 中同架构安装包的校验值对照。已安装 macOS 版的用户可在「设置 → 关于与更新」使用双轨增量自动更新（支持实时字节进度、取消下载与更新亮点提示）。

```sh
shasum -a 256 Sip-macos-arm64.dmg   # Apple Silicon
shasum -a 256 Sip-macos-x86_64.dmg  # Intel
```

</details>

### 阅读与搜索快捷键

在「设置 → 阅读、双语与输出 → 阅读进度显示」切换书页式页脚、滚动时显示或隐藏。点「演示滚动」可预览效果。文章、精读和导读中点百分比可回到顶部，再点一次返回原处。

输入文字时，单键操作会让位给编辑框。Windows 和 Linux 上用 `Ctrl` 代替 `⌘`。

| 想做的事 | 操作 |
| --- | --- |
| 给助理听写 | 在输入框按 `⌘⇧M` 开始或完成。录音时按回车只结束听写，按 `Esc` 取消。 |
| 专心读一篇长文 | 按 `F` 收起导航和文章列表，按 `Esc` 退出。播放页的 `F` 切换全屏。 |
| 把精读或问答移到中间 | 点伴读栏顶部的双向箭头，与播放器交换位置。下次打开会保留顺序。 |
| 专心读一集节目 | 点伴读栏顶部的专注按钮。底部可以播放、拖动进度、调速和展开视频。按 `Esc` 先收起画面，再退出专注。 |
| 选择文章侧栏标签 | 到「设置 → 阅读、双语与输出 → 文章侧栏标签」分别选择卡片和笔记。AI 对话始终保留。按 `H` 可临时查看已隐藏的笔记。 |
| 选择伴读标签 | 点标签旁的下拉箭头，或到「设置 → 阅读、双语与输出 → 音视频伴读标签」。字幕和问答固定，精读、卡片、导读可分别开关，也可全开或全关。上下布局的字幕在播放器下方。 |
| 连续翻篇 | 按 `J` 读下一篇，按 `K` 返回上一篇。专注时也能用。 |
| 调出导航或笔记 | 按 `[` 切换左栏，按 `H` 打开笔记。`]` 切换伴读栏或字幕栏。 |
| 查找当前列表或字幕 | 按 `⌘F`。在文章列表按回车可立即查找。 |
| 查本地内容或在线来源 | 按 `⌘K`。用方向键选择，按回车打开。输入 `>` 可查命令。 |

### 选择与管理阅读字体

打开文章排版，在「中文字体」右侧点「管理字体」。在「已添加」移除常用字体只会取消 Sip 内的快捷项。如果正在使用它，当前阅读区域会切回默认字体。移除导入字体会删除 Sip 的副本，保留原文件和系统字体。

「开源字体」提供源样明体、源样黑体和源泉圆体的离线字样。点「下载预览」后可输入自己的文字，确认效果后点「添加并使用」。样文留在本机。也可以打开 [OSFCC](https://drxie.github.io/OSFCC/) 查找更多字体，下载并解压后在 Sip 导入 TTF、OTF、WOFF 或 WOFF2 文件。

### 在 Windows 和 macOS 导出 A4 PDF

打开文章，选择右上角「更多操作 → 导出为 A4 PDF」。文件保存在系统下载文件夹。同名文件会自动编号。音视频的精读、导读、问答和字幕也能导出 A4 PDF。

导出前在排版面板选好字体。精读和导读共用阅读字体，问答使用问答字体。文章和字幕分别使用各自的中文字体，并沿用英文偏好。代码块保留等宽字体。修改字体后重新导出即可。

Windows 使用 [Microsoft Edge WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。如果提示无法启动渲染器，请安装或更新运行时，再重新打开 Sip。

### 下载带双语字幕的视频

右键点击视频，选择「下载视频…」。本地文件请选择「导出视频…」。画质可选「自动」，也可指定分辨率上限。

- **发布到其他平台**　先确认本集已有原文和译文，再选「烧录到画面」→「双语」。点「换一句」抽查真实字幕，切换字体和上下顺序。烧录的字幕会永久留在画面中。
- **留给自己看**　选「可开关字幕」，在支持字幕轨的播放器里按需显示。缺少译文的片段只显示原文。

## 数据和隐私

- **仅本地搜索**　全局搜索默认会向在线来源查询。查找私人笔记时，在输入前勾选「仅本地」。Sip 会记住选择，网址也按本地关键词处理。取消勾选后，框内已有的词要再次提交才会用于联网搜索。已发送的查询无法撤回。
- 阅读进度、订阅、划线、笔记与本机密钥保存在设备上的 SQLite 与受限权限文件中。音视频订阅、字幕和模型默认与同机 SubCast 共用。订阅刷新、在线书源、微信读书同步和模型下载需要联网。
- **社区共享默认开启。** Sip 会查询 SubCast 社区缓存。符合条件的字幕、导读、精读和 AI 图文卡片可能上传到共享服务。处理私密材料前，请避开这些功能。详见 [共享逻辑](ext/sip-native/src/cards.rs) 和 [安全与数据说明](SECURITY.md)。
- 使用在线翻译、云端转写或 AI 伴读时，所选内容、音频或上下文会发送给相应服务。本机 CLI Agent 也可能调用付费云服务。只把本机 MCP 的访问令牌交给你信任的客户端。

## 从源码运行

### macOS（Apple Silicon）

准备好 Xcode 命令行工具、CMake、Python 3、Rust（`1.99.1`，见 [rust-toolchain.toml](rust-toolchain.toml)）与 [Native Shell](https://nsh.dev/)（当前使用 `nsh 0.11.1`）。请在空的父目录中开始：

```sh
git clone https://github.com/joeseesun/sip.git
cd sip
bash scripts/prepare.sh
export RUSTUP_TOOLCHAIN=1.99.1
nsh check
SIP_DATA_DIR="$(mktemp -d)" SUBCAST_DATA_DIR="$(mktemp -d)" nsh test
bash scripts/dev.sh
```

看到阅读窗口后，打开「电子书架」检查示例书。开发运行默认使用日常数据目录，需要隔离时先设置 `SIP_DATA_DIR` 和 `SUBCAST_DATA_DIR`。部分集成测试需要联网。

### Linux x64 预览版（Ubuntu 24.04）

在下载目录中保留压缩包及同名 `.sha256` 文件。每次只验证和解压一个版本。校验通过后，运行以下命令中的启动步骤。

```sh
sudo apt install libgtk-4-1 libwebkitgtk-6.0-4 gstreamer1.0-plugins-base gstreamer1.0-plugins-good
sha256sum -c Sip-*-linux-x86_64.tar.gz.sha256 &&
  tar -xzf Sip-*-linux-x86_64.tar.gz &&
  cd Sip && ./Sip
```

如需从源码构建，参考 [Linux 构建流程](.github/workflows/build-linux.yml)。全局快捷键依赖桌面环境提供的 Portal 服务。

### Windows（x86_64）

除直接下载 [GitHub Releases](https://github.com/joeseesun/sip/releases/latest) 中的 `Sip-*-windows-x86_64.zip` 外，也可本地源码构建：

1. **环境要求**：Visual Studio MSVC C++ 构建工具、CMake、Python 3、Rust、`LLVM 18`（设置 `LIBCLANG_PATH` 指向 LLVM 18 `bin` 目录以兼容 `bindgen 0.71.1`），以及 Native Shell（`irm https://nsh.dev/install.ps1 | iex`）。
2. **准备资源与构建**：
   ```powershell
   python scripts/pack-hackerbooks.py --sample
   $env:LIBCLANG_PATH = "C:\Users\$env:USERNAME\AppData\Local\llvm18\bin"
   nsh check
   nsh package --target windows
   ```
   产物位于 `.nsh\out\Sip\`（含 `Sip.exe`）与 `.nsh\out\Sip-<version>-windows-x86_64.zip`。Windows 端自动启用系统原生标题栏以避让窗口控制按钮，并屏蔽 macOS `.nshpkg` 热更新覆盖。

**源码版与安装包的区别**　音视频、转写与词典底层核心 `subcast-core` 及压缩词典已直接内嵌在 Sip 仓库（`ext/subcast-core/` 与 `ext/sip-native/assets/dict/en.sqlite.gz`）中，无需额外克隆 `../subcast`；准备脚本仅校验内嵌核心并生成 6 条 Hacker Books 示例书目。完整榜单的第三方封面和书评不随源码分发，它与书架里的 6 本完整 EPUB 是两套独立数据。

<details>
<summary>代码地图与离线阅读引擎</summary>

| 入口 | 职责 |
| --- | --- |
| [App.tsx](App.tsx) · [src](src) | Native Shell 窗口、TSX 阅读界面、多模态工作台、播放器与状态管理 |
| [ext/sip-native](ext/sip-native) | Rust 订阅/社交/转写、SQLite FTS5、云同步、讲解视频、卡片绘制与本机 MCP |
| [ext/subcast-core](ext/subcast-core) | 内嵌音视频、YouTube/播客提取、ASR/TTS、跟读与多引擎翻译核心库 |
| [book-engine](book-engine) | WKWebView 离线阅读器（Foliate / PDF.js / Defuddle）、Kindle 转换与 Joka 海报引擎 |
| [tests](tests) · [App.test.tsx](App.test.tsx) | 合成数据回归测试与客户端集成测试 |

普通构建直接使用仓库内提交的离线资源。如需重建离线引擎或海报样张，请参阅 [CONTRIBUTING.md](CONTRIBUTING.md) 和 [NOTICE.md](NOTICE.md)。

</details>

<a id="support"></a>
## 关注与打赏

我是向阳乔木。我在公众号「向阳乔木推荐看」分享 Sip 的用法、AI 工具实测和独立开发笔记。如果 Sip 帮你读完了一篇收藏很久的文章，欢迎给项目点个 Star，或请我喝杯咖啡。

| 关注公众号 | 微信赞赏 |
| :---: | :---: |
| <img src="assets/about-wechat-qr.jpg" width="172" alt="微信公众号「向阳乔木推荐看」二维码"> | <img src="assets/about-reward-qr.png" width="172" alt="向阳乔木的微信赞赏码"> |
| 向阳乔木推荐看 | 支持 Sip 持续开发 |

[博客](https://blog.qiaomu.ai/) · [乔木推荐](https://tuijian.qiaomu.ai/) · [X @vista8](https://x.com/vista8) · [GitHub @joeseesun](https://github.com/joeseesun) · [个人主页](https://qiaomu.ai/)

<a id="thanks"></a>
## 致谢

- 感谢 [@power3000](https://github.com/power3000) 贡献 Windows 适配和多引擎翻译改进，也感谢[所有贡献者](https://github.com/joeseesun/sip/graphs/contributors)和提交复现步骤、订阅样本的读者。
- 感谢 [BestBlogs](https://github.com/ginobefun/BestBlogs) 公开维护 OPML 订阅包，感谢 [中文独立博客列表](https://github.com/timqian/chinese-independent-blogs)、[TelaRead](https://telaread.com/discover/blogs) 和持续提供 RSS 的作者们。Sip 从这些目录中筛选订阅地址，文章由各站点提供。
- [Native Shell](https://github.com/longbridge/nsh) 提供桌面窗口与原生控件，[Foliate.js](https://github.com/johnfactotum/foliate-js) 和 [PDF.js](https://github.com/mozilla/pdf.js) 负责书页渲染，[SubCast](https://github.com/joeseesun/subcast) 提供音视频和转写能力。更多项目与许可见[第三方声明](NOTICE.md)。

## 参与项目

[报告问题或提建议](https://github.com/joeseesun/sip/issues) · [贡献指南](CONTRIBUTING.md) · [安全反馈](SECURITY.md) · [行为准则](CODE_OF_CONDUCT.md) · [官网源码](https://github.com/joeseesun/sip-website)

Sip 自有代码使用 [AGPL-3.0-only](LICENSE)。第三方组件、字体、书籍和封面保留各自的许可，详见 [NOTICE.md](NOTICE.md)。

---

## English

**Sip brings RSS, podcasts, videos, social feeds, local Markdown folders, and ebooks onto one native desktop reading desk.** [Visit the website](https://sip.qiaomu.ai/) or download the notarized macOS DMG for [Apple Silicon](https://github.com/joeseesun/sip/releases/download/v0.5.6/Sip-macos-arm64.dmg) (macOS 14+) or [Intel](https://github.com/joeseesun/sip/releases/download/v0.5.6/Sip-macos-x86_64.dmg), or grab the latest **Windows x86_64** build from [GitHub Releases](https://github.com/joeseesun/sip/releases/latest). Drag Sip to Applications on Mac. All six bundled starter books work offline with no AI key required.

**Install.** On macOS 14+, run `brew install --cask joeseesun/tap/sip`. For [Windows x64](https://sip.qiaomu.ai/en/download/#windows) and [Ubuntu 24.04 x64 preview](https://sip.qiaomu.ai/en/download/#linux), verify SHA-256 and extract the archive. Run `Sip.exe` or `./Sip`. Download updates manually on these platforms. Since v0.4.7, Windows users can check for a new ZIP in Settings. Quit Sip and extract the entire archive to a new folder before launching the updated executable.

**Export an A4 PDF on Windows or macOS.** Choose **Export as A4 PDF** from the article menu or export a Deep Read, Guide, Q&A, or transcript. Deep Read and Guide share a font. Q&A uses its own font. Articles and transcripts use their respective fonts and your English font preference. Code stays monospaced. Sip numbers duplicate titles in Downloads. On Windows, PDF export and explainer videos use [Microsoft Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2/).

**Clip from Chrome.** Open Sip 0.4.1 or later and pair [Qiaomu Clipper](https://chromewebstore.google.com/detail/jniolfihillilkoajpnonlbkhfkiicoo) 1.20.0 or later in extension settings. Enable X bookmark sync to save new bookmarks locally. If the store lists an earlier version, wait for the update.

**Set your lookup preference.** In Settings, search for “Double-click a word in a book” to pick the offline dictionary, quick translation or AI context. The word card remembers changes in both EPUB and PDF.

**Read long answers at your pace.** Scroll back in a book conversation to pause automatic scrolling. Use the up arrow to revisit the question and the down arrow to follow new text again.

**Take your highlights with you.** With write-back enabled for the clip folder, Sip saves the passage, your note and your translation in Markdown. Open the file in a fresh library to review it with the same hint. Older clips gain saved translations on their next write-back.

**Dictate a question.** In assistant chats, practice cards and reading panels, click the microphone or hold it while speaking. In the input, press `Cmd+Shift+M` (Windows/Linux `Ctrl+Shift+M`) to toggle dictation. Enter finishes recording, Esc cancels. Edit the text before sending. Desktop dictation runs for up to two minutes using a local model or a cloud service you confirm.

**Start with a question.** A suggested article, web clip or Markdown note can open at the highlighted sentence. The assistant prompts you to check a percentage, explanation or comparison. Continue the conversation with the passage and question together.

**Follow an idea into another article.** Choose **More like this** on an article in your daily suggestion or five-minute pick. When another unread article shares a topic with that sentence, Sip shows the next passage and its source below the original card. Select the passage to read it in context.

**Try a short study session.** In Learning Assistant, type “I have five minutes” for one reading suggestion, or “Find a counterpoint” to compare two passages. Tab fills a suggested follow-up for editing before you send it. Tap a passage to see it in context. If a full read takes longer, Sip looks for a passage you can start with, something to resume or a topic you follow. Each of the six bundled books comes with an opening question on its first preview. Both actions work without a chat model. On a daily review card, use a saved translation as a hint. Reveal the original. For long passages, select **Show full excerpt** to see the whole highlight and translation. Check the source. Your answer stays on the card when you return. Schedule another attempt or ask for feedback and try a new example. Adjust topics and quiet hours in Preferences & reminders.

**Go one step deeper.** If you miss a percentage, Sip shows the gap in percentage points. **Try again** keeps your review date. After a match, explain the baseline or choose **New example**. Where the original passage has an unambiguous match, choose **Show context** to read the nearby lines used in the answer.

**Follow a passage.** With a model connected, choose **Talk It Through** to ask the question on the card. The assistant uses that passage, replies in the interface language and suggests one thing to check. Select **See in context** under the reply to reopen the passage. Your draft stays in the composer.

**Pick up an interrupted answer.** If you stop a reply or lose the connection, the text you saw stays in the current session. Choose **Try again** to ask about the same passage or practice answer. For an ordinary question, edit it before sending again, or copy it if the composer already holds a draft.

**Guide the next pick.** Use **More like this** or **Less like this** on a reading card. The assistant uses the passage you saw to distinguish articles with similar titles.

**[Jump to the visual tour](#tour)**

- **Daily Briefing & Speculative Prefetch.** Wake up to a 3+10 magazine briefing with past issues, a podcast-style spoken audio briefing with a persistent mini-player, real-time pictorial playback, optional video briefing export, and 800ms background prefetch so pressing `J` opens the next article and its bilingual preview instantaneously.
- **Podcast & Video Studio.** Import Apple Podcasts, YouTube, Bilibili, TED (official bilingual subtitles), or local media files. Transcribe locally (Qwen3-ASR / Cohere with pause & resume) or in the cloud, click overlaid in-video bilingual subtitles to replay or look up words, practice with an inline Shadowing coach bar, and choose companion tabs for reading and Q&A.
- **Pinterest** Open Discover → Pinterest gallery or the Featured gallery button in Pinterest settings. Choose Pinterest in the search menu to find Pins, profiles or boards. Enter `@username` to find a creator. Clear the query to return to the gallery. Paste a public profile or board link to preview and subscribe. Sign in from the gallery or social settings to browse personal recommendations and saved boards in a separate Pinterest window. After sign-in, Sip loads the board list. Choose Import my boards in the gallery or settings, select boards, then choose Sync selected. Existing subscriptions are skipped. Failed items stay selected for retry. Only public feeds sync. If boards are missing, refresh or paste a public link. Signing out clears the session and candidates, keeping existing subscriptions.
- **Omnichannel Feeds, Social & Clipper.** Browse blogs, newsletters, WeChat publications, podcasts and video channels in Discover. Paste an [RSS link](#feeds) to preview recent posts. You choose which sources to follow. Connect 14+ social platforms (X with bookmarks & Articles, Weibo, Jike, Zhihu, Bluesky, Reddit, GitHub, Substack, Mastodon, V2EX, Threads), dual-track Hacker News reading (original article + AI discussion digest + translated comments), Obsidian vaults, 3-layer readability extraction (`dom_smoothie` + offscreen Defuddle), and a Jot-style global silent clipboard clipper (`⌥⌘O`).
- **Ebooks & Academic PDFs.** Read EPUB, PDF, MOBI, AZW3, CBZ, TXT, and Markdown offline. PDFs offer four views (Original / Side-by-Side / Reflow / Translated), object-level dark mode preserving RGB images, hover citation previews, lossless annotated PDF export, and an optional 67MB local layout model. EPUBs add chapter-level inline bilingual reading, anchored lookup popovers, Read-Along audio sync, WeRead highlights, Calibre import, and bidirectional Kindle / KOReader sync.
- **Source-Cited AI, Cards & Explainer Videos.** Chat alongside the text with `[S1]` clickable citations, collapsible `<think>` traces, interactive mindmap / SVG / HTML / Infographic artifacts, inline image generation, multi-ratio illustrated card decks, and pure-client 1080p AI explainer videos (6 palettes, TTS + ambient BGM ducking, VideoToolbox on macOS, WebView2 and FFmpeg on Windows). Route 9 AI workflows independently across local CLI agents (Claude Code, Codex, Kimi, Qwen, Antigravity) or cloud/local APIs (ChatGPT OAuth, DeepSeek, OpenRouter, Gemini, Ollama).
- **Bilingual Mastery, Knowledge Hub & Posters.** Fast 6-engine free translation (Edge, Google, Google2, Yandex, DeepL Free) plus context-aware AI translation, 8-level difficult-word highlights, sentence grammar analysis, Word Atlas illustrated flashcards & spelling drills with AnkiConnect export, Active Recall pills, widescreen `⌘K` 4-way streaming search, and 48 offline Joka quote posters.
- **Native Craft, Cloud Sync & Local MCP.** Five light/dark editorial themes, 4 UI languages (Simplified/Traditional Chinese, English, Japanese), cross-modal learning stats with a 24-hour clock, 7-domain sync over either local cloud-drive folders (iCloud / OneDrive / Nutstore) or WebDAV, and an embedded local MCP server (`127.0.0.1:41937/mcp`) with separated read/write Bearer tokens.

Under **Settings → Reading, Bilingual & Export → Reading progress**, choose **Page footer**, **On scroll**, or **Hidden**. Select **Preview scroll** to try it. In articles, deep reads, and guides, click the percentage to jump to the top and click again to return.

**Article sidebar.** In **Settings → Reading, Bilingual & Export → Article sidebar tabs**, toggle Cards and Notes independently. Press `H` to see hidden notes temporarily.

**Save several replies as notes.** In an article, book or episode, open the arrow beside the save button below a reading assistant reply. Choose the multi-select option, then select questions and answers. Save them as one note, save each separately or ask AI to turn them into a summary.

**Daily Briefing.** Use the quick reads to ask for more or fewer stories on a topic. Sip uses your latest choice. Bulk read marks and brief visits do not count as interest. Removing a bookmark removes its boost. Sip ranks candidates locally. Public picks require a publication date within the last two weeks. Optional AI editing receives candidate titles, excerpts and source details without a separate list of your recent reads.

Current and past issues show available Chinese text first. Sip translates missing titles and summaries in the background. After a connection error, choose **Translate remaining items into Chinese** to retry without changing the reading order.

**Audio captions.** In the side-by-side layout, timed captions appear below the player. Click the current line to replay it or the next line to jump ahead. Narrow windows prioritize the current line. Toggle captions next to playback speed.

**Episode reading.** Use the two-way arrow to swap the player and reading pane. Focus mode centers the text and keeps playback controls below it. Press `Esc` to hide the video preview, then leave focus mode. Use the arrow next to the tabs to show any combination of Deep Read, Cards and Guide. Transcript and Q&A stay available.

**Reading and search shortcuts.** Press `F` to focus on an article, `J` or `K` to move between articles, and `Esc` to restore the columns. Press `[` for navigation and `]` for notes or subtitles. Use `⌘F` to search the current list or transcript. Use `Ctrl` in place of `⌘` on Windows and Linux.

**Manage reading fonts.** Open the article typography panel and choose **Manage fonts**. In **Open source**, compare specimens offline, then download a preview to try your own text locally. **Add and use** applies the font in Sip. Browse [OSFCC](https://drxie.github.io/OSFCC/) for more fonts to import. Removing a shortcut or an imported copy in **Added** leaves your system fonts and original files intact.

**Download a video with bilingual subtitles.** Right-click a video and select **Download video…** or **Export video…** for a local file. Choose a resolution limit or leave it on **Auto**. For sharing, select **Burn in** → **Bilingual**. Use **Another line** to preview the episode’s captions and check the font and line order. Burned-in text stays on screen. Choose **Switchable** to turn subtitles on or off in a compatible player. Bilingual export requires an existing translation. Untranslated lines show only the original.

**Local search.** `⌘K` searches both your library and online sources by default. Select **Local only** before typing a private query. Sip remembers the choice and treats pasted links as search text. When you uncheck it, submit the current query again to search online. Earlier requests cannot be recalled.

**Privacy and costs.** Reading history, notes, and local keys stay on your device. Sip shares media data with the local SubCast installation by default. Community cache sharing is on by default: eligible transcripts, guides, deep reads, and AI card decks may be uploaded to SubCast. Avoid those features for confidential material. Online translation, cloud transcription, and AI providers receive the selected text, audio, or context. Local CLI agents may still invoke paid cloud services. Local transcription requires downloading a model first. See [SECURITY.md](SECURITY.md) and [ext/sip-native/src/cards.rs](ext/sip-native/src/cards.rs).

**Build from source.** Follow the [commands above](#从源码运行) with **NSH 0.11.1**, **Rust 1.99.1**, CMake, Python 3, and Xcode Command Line Tools (or MSVC + LLVM 18 on Windows). `subcast-core` and the compressed offline dictionary are bundled directly inside `ext/subcast-core/` and `ext/sip-native/assets/dict/en.sqlite.gz`. See [CONTRIBUTING.md](CONTRIBUTING.md) and [NOTICE.md](NOTICE.md). Sip’s own code is licensed under [AGPL-3.0-only](LICENSE).

[Follow or support Sip](#support) · [Acknowledgments](#thanks) · [Report an issue](https://github.com/joeseesun/sip/issues)
