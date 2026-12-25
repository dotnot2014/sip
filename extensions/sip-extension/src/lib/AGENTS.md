# extensions/sip-extension/src/lib/
> L2 | Parent: ../../AGENTS.md

voiceClient.ts: 读取模型偏好，按静音切分采样，维护字幕绝对时间并导出 SRT。
voiceSettings.ts: 展开时读取本机模型与进度。用户确认后下载。
voicePanel.ts: 在来源页控制播放和转写。独立扩展页读取用户选取的文件。
localMic.ts: 录音结束后交给本机识别。取消或切页时释放设备。
types.ts: 保存语音偏好。声明默认关闭的网页悬浮球、正文上下文和桥接响应。外部编号标识网页划线。
storage.ts: 串行合并浏览器本地设置。忽略旧版自动保存的悬浮球默认值。统一运行时消息发送。
sipBridge.ts: 握手支持 scopedClipV1 才传已选范围。语音请求限回环地址，不跟随重定向。跨标签合并同题请求，取消未提交的旧请求。核对练习能力和回执编号。按旧值更新划线译文。配对和认证 Sip 回环服务，调用学习与剪藏接口。剪藏按文章编号打开。
domainRules.ts: 规范域名并匹配站点开关。
bilingualPage.ts: 找出可译原文，优先翻译视口内段落。校验导航和原文变化后再写回译文。
clipMetadata.ts: 校验文章网址和首发标记。多篇同页时排除其他署名。
bilingualExporter.ts: 标记正文范围。保留代码行。整页补全裸代码。MathML 优先保留 TeX 原式。双语朗读按段读取已有译文。提取原文供剪藏和伴读。打印与 EPUB 可保留双语。
translationLine.ts: 逐段提交译文，保留原文和译文的对应快照。缺译保留原文并提供重试。
translationCache.ts: 按文本、语言、引擎和翻译偏好复用内存与 IndexedDB 结果。
standaloneTranslate.ts: 独立 Google 翻译客户端和响应解析。扩展运行时未接入。
inputTranslator.ts: 在可编辑字段识别三次空格。按输入语言请求翻译后替换文本。
imageOverlay.ts: 在图片旁显示后台解读结果，提供复制和保存笔记。
selectionAnchor.ts: 用原文选区钩住重复引文。把同段译文选区还原为整段原文锚点。
selectionEngineChoice.ts: 对比避开本次引擎和实际来源。只有显式保存才改划词默认。
selectionPopover.ts: 长选区使用本机朗读。在当前选区交换两版译文。复制和划线共用选定结果。切换引擎后丢弃旧回执。
selectionPopoverModel.ts: 统一选区查询和可用译文。记录练习回执。计算卡片位置和稳定划线编号。
selectionPopoverView.ts: 区分本次译文、对比来源和划线存档。仅已存划线展示练习。重绘保留焦点与滚动。
highlightPractice.ts: 选区和已存划线共用「考考我」。同一张卡片合并重复点击，离开后丢弃迟到回执。
selectionSavedEdits.ts: 对比选择和手动改译都按已存值核对。批注独立写入，回执保留未提交的修改。练习以已保存的划线为准。
webHighlighter.ts: 恢复并定位网页原文划线。在批注卡校订译文或练习原句。重排、滚动和换页时重算可见位置。
vocabHighlighter.ts: 在原文中匹配已存词形和短语，精确读取命中位置的语境。
difficultAnnotator.ts: 按难度扫描原文并展示词汇提示。
companionStudy.ts: 按页面和有序引文组隔离追问。临时选文只留在会话。已存划线按编号回跳或交给桌面出题。
companionSessions.ts: 按网页地址保留导读、对话与草稿。请求和笔记写回各自来源。
companionPresentation.ts: 提供原句对读、伴读与听写样式、文字渲染和词汇发音。
companionVoice.ts: 默认本机听写。显式选择浏览器模式后另行确认。临时句仅预览。最终句只回填原草稿。
companionBrainUI.ts: 侧栏和抽屉共用学习助理和问答框。换来源或关闭时取消听写。
companionDrawer.ts: 封闭影子树隔离听写和草稿。传递选文和定位回调。会话跨抽屉开关恢复并跟随当前地址。
clipReceipt.ts: ClipDocument 携带可选的正文范围和首发时间。合并来源页的剪藏请求。回执按保存编号打开，失败在原页重试。
knowledgeSpotlight.ts: 在网页内检索 Sip 知识库并展示按类型筛选的结果。
sipMark.ts: 按显示尺寸生成同一折带 S。工具栏导出与网页入口共用。
floatingPill.ts: 显示阅读入口和快捷菜单。展开隐藏选项后，按本页、此站或所有网站请求隐藏。卸载时移除监听。剪藏交给来源页回执。
readability.ts: 估算阅读量，识别 PDF 与 arXiv 入口。
pdfBanner.ts: 在网页显示 PDF 导入入口，交给后台打开。
youtubeSubtitles.ts: 本机结果优先于迟到的站点字幕。把 YouTube、B 站和 Netflix 的播放器事件接入双语字幕、时间轴与学习操作。
videoCaptionFormats.ts: 解析 JSON3、XML、VTT、TTML 和 B 站字幕。提供轨道选择规则。
videoSubtitleStyles.ts: 定义视频字幕浮层、平台原始字幕显隐和学习控件样式。
captionMerger.ts: 合并相邻字幕碎片，从字幕词汇里挑选练习词。
videoTranscriptPanel.ts: 展示和筛选字幕，调用播放器定位并交给原位查词。

[PROTOCOL]: Update this header on change, then check AGENTS.md
