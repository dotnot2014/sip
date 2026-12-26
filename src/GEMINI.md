# src/
> L2 | Parent: ../AGENTS.md

Member list
utils/highlightOverlap.ts: 按选区锚点识别已有划线。区分同文不同位置。
utils/sipUi.ts: 解析和校验对话中的交互卡片。分离完整数据与流式片段。
types.ts: 声明记忆回执、检索结果与版本。AssistantSessions 约定当前会话和其他对话标题。约定书库插件、传书、PDF 批注与术语类型。资料卡携带可选原句和起播秒数。学习回顾与主动提醒独立配置。区分普通消息和本轮输入预测。区分本地未读笔记和网页剪藏。导读和对读用各自的文章编号和原句定位。出处保留答题时的前后文。练习按划线或词条关联例句、译文、批注和作答。推荐条目和选读卡共用原因编号和原始主题。定义主动建议和限时选读的原句、学习建议、助理消息、多处例句与剪藏定位。区分音频和视频的字幕开关。PdfFonts 约定本次 A4 导出的字体。简报携带待补译数量。定义 `ClipsMixedItem`、`mode: "clips"` 与 `collection: "imported"` 支持「剪藏与导入」三栏混排。定义下载能力、选项、字幕样本和实测进度。MediaEpisode 携带单集收藏标记。MediaEpisode 将命中译名和频道别名分开。日报新建和重绘分别用 creativeHint 与 reuseAction.creativeHint 传递本次风格。定义 `SidebarSortMode` 与 `sidebarExpandedFolders`、本机字体条目（`SystemFontEntry`）、可扩展社交平台连接器（`SocialPlatformSpec`）、Hacker News 双轨结构（`HnMeta`、`HnDiscussionBundle`、`HnTopicId`、`hnOrigin`/`hnSourceMode`）、视频与外链卡片（`SocialVideoMeta`、`SocialLinkCard`）、双语排印模式/顺序/样式（`BilingualDisplayMode`、`BilingualOrder`、`BilingualStyle`、`autoBilingual`）、跨模态学习统计与开关偏好、`PersonalFeed` 入库时间与内容活跃度字段。EpisodeDetail 引用 study 的章节、校准和离线音频路径。 单集详情携带上一版标识。定义 Sip 独立的转写偏好、节目倍速与朗读语速。 定义阅读、媒体、文件夹、书架、学习和设置的 IPC 数据结构。
api/client.ts: importTranscript 上传字幕文件文本。成功写入后通知图标挑战。助理会话切换和图片写入传递会话编号。查询 Pinterest 作者与画板。调用传书、书库和 PDF 批注接口。传递本轮图片编号和创作意图。查询 Pinterest 会话与画板，按域退出。听写绑定原生录音编号。主动消息传递语言。请求可选的输入预测。助理追问重试区分学习轮次和输出流。约定同主题选读、助理动作和原句反馈、按划线编号回到原文和前后台的剪藏轮询。简报可只读本机译文。previewCatalogFont 下载指定开源字体。addCatalogFont 将预览加入导入列表。发现目录按偏移复用分页接口。按播放位置查询单集画质、字幕选项和预览样本。getSavedCounts 分列站内收藏。listEpisodes 按 onlyFavorites 筛选。换篇传递 issueDate。封装 SipEngine 请求。提供 `reorderFolders`/`saveSubscriptionOrder` 侧栏分组与订阅手动排序接口、本机字体扫描（`listSystemFonts`）与自定义字体导入/移除接口（`importBookFont`、`deleteBookFont`）、动态搜索/预览/订阅（含即刻、Bluesky 连接测试与小红书单篇按需水合 `hydrateXhsArticle`）、批量恢复（`restorePersonalFeeds`）与批量标已读（`batchMarkSourcesRead`）、Hacker News 双轨接口（`fetchHnStories`/`fetchHnDiscussion`/`generateHnDiscussion`/`translateHnComments`）、全文抓取、段落批量双语对照翻译（`translateBilingualParagraphs`，附带文章标题与作者语境）、学习心跳与跨模态统计、本地订阅、选文翻译、查词、生词收藏、逐书同步和海报预览与保存。
utils/assistantImage.ts: 识别省略主题的绘图追问。先取选文，再取当前会话最后一条完整回复。
utils/assistantLinks.ts: 区分助理回答中的本地内容、订阅预览和外部链接，并在渲染期将原始 `.xml`/RSS/媒体/社交/外链改写为短 `sip://` 预览链接与可读悬停提示。
utils/assistantPickReason.ts: 选读卡和聊天搜索共用四语推荐理由。内置示例书的限时试读按版本给出开篇问题。保留原题、主题和原句。
utils/assistantNextStep.ts: 复制短聊带时间和地址。朗读只补来源。隐藏流式预测标记和预测文字。短划线要求回忆原词。导读与对读共用文章原句。给未读笔记标明来源。逐字核对后按原句出追问。保留符号和小数。百分比显示差值。只将新问题的作答交给模型。统一流式和中断回复的可读正文。用原句共有的短语解释显式偏好。主动导读和单篇选读按比例、因果、限制、比较、适用条件和并列作用提问。追问将短问题与练习材料分开传递。复制和朗读保留出处和试读问题。生成回忆题、筛除泄题译文并核对作答。
utils/assistantPersonas.ts: 将内置助理映射到本地头像与口吻。
utils/assistantThinking.ts: 为 9 位学习助理提供四语无名前缀、带冷幽默与深夜彩蛋的分拍思考文案轮播引擎。
utils/folderTree.ts: 为侧栏与分组编辑按原序建立两级索引。
utils/passageFocus.ts: 将归一化锚点换算成原生正文中的 UTF-16 位置。
utils/windowPlacementGuard.ts: 按显示器配置记住主窗口摆放。显示器休眠唤醒或短暂断开后放回原位，调整期内的系统改动不记录。
utils/workspaceLayout.ts: 设置页优先保留分类与正文的双栏宽度。按正文或播放器所需宽度计算临时列宽。只返回显示值，不写入偏好。
utils/format.ts: 区分 Pinterest 公开源和单张图片地址。识别 X/微博/Bluesky/即刻/知乎/Reddit 与小宇宙/播客 RSS 链接。Human-friendly date/time, media duration, timestamp parsing, and URL helpers.
utils/discoverSearch.ts: 按入口缓存目录检索文本。按地址查找首个订阅。翻译链接操作和账号标签。为键盘、预览和订阅提供同一来源标识。归一化并去重发现候选（乔木精选/RSS/博客/视听/Hacker Books/远程播客与社交博主），提供链接直达分类与已订阅判断，供 `CommandModal` 与发现流程复用。
utils/manualSignIn.ts: 定义站点表单和外部浏览器入口。保存前拒绝导出文件。只返回本地化提示。
utils/socialMeta.ts: Pinterest 标记为图片平台。灯箱和图库共用缩略图地址。刷新剪藏视频和图片的本地访问地址。保留路径里的加号。统一可扩展平台注册表（`SOCIAL_PLATFORM_REGISTRY` 含图标字标与深浅自适应品牌色）与小红书 UI 开关（`SHOW_XHS_UI_ENTRY`）、跨平台识别（`isMacPlatform`/`isWindowsPlatform`）、WebView 登录错误过滤与代理诊断（`isBenignWebViewError`/`formatLoginLoadError`）、6 级列表缩略图提取（`extractSocialThumbnail` / `extractArticleThumbnail` 含正文 HTML 首图兜底）、多媒体角标提取（`extractArticleMediaFlags`）、`social_meta_json` 解析、代理地址重签/解包（`unwrapSocialProxyUrl`）、清理 `<img>` 占位（`stripHtmlImages`）与历史引用污染并去重短长动态/X书签正文。
utils/articleInk.ts: 校验原文内联字色。低对比度正文继承主题。调亮或加深彩色强调字。
utils/articleImages.ts: 展开过深的引用，保留原文和图片顺序。校验原文字色并解包 wechat2rss 原文跳转。对明确的 HTTP(S) 原图链接提升缩图。原图按栏宽排版。加载时保留点击区域。灯箱识别旧缩图地址。保留普通链接和小图有效尺寸。拆分图文混排，按正文顺序收集图注和灯箱图片。
utils/wechatLinks.ts: 将 wechat2rss `/link-proxy/?u=...` 或 `weixin://` 跳转解包为桌面浏览器可直接打开的 `mp.weixin.qq.com` 原文链接，改写「跳转微信打开」文案，并清理摘要末尾残留提示。
utils/articlePrefetch.ts: 停留 800ms 后预取后两篇正文、媒体和首屏译文。切篇停止后续预取，已发请求回填原篇。预取不改已读状态。
utils/hudPlacement.ts: 按 NSH 坐标选屏。根据屏幕可用区域定位桌面提示。
utils/globalClipper.ts: 一次剪藏固定使用同一块屏幕。剪贴板全局快捷动作引擎（静默剪藏网页全文/音视频/文字闪念 `triggerGlobalClipboardClip` 与唤起直读 `triggerGlobalClipboardOpen`，默认仅启用 `⌥⌘O`，全分支提供应用内 Toast + 后台浮动 HUD + 系统通知点击直达的「查看」反馈）。
utils/globalShortcuts.ts: 统一系统级全局快捷键注册中心（5 项核心全局动作，默认仅绑定 `⌥⌘O` 静默剪藏以规避冲突、其余留空按需录制；规范化与平台键帽格式化、GPUI macOS Option 键逆映射录制器、冲突检测与互换补丁、录制期间自动挂起 OS 热键）。
utils/articleContextMenu.ts: 统一文章右键菜单构建器（阅读状态 / 原文与文件 / 工具与偏好 / 底部独立危险删除 4 组最佳实践结构，含原生 SF Symbols 与场景感知推荐噪声过滤）。
utils/bilingual.ts: 剪藏地址按字符或括号组匹配。保留并排图片与图后链接。 支持 `html` 与 `markdown` 两种源格式切分与 `stripMarkdownToPlain`。translateArticleBatches 每次最多请求 48 段。切文后丢弃迟到结果并停止后续批次。导出 `bilingualToggleTick` 快捷键信号、`isPredominantlyForeignArticle` 全篇语种判定与标签感知的逐行/逐段非中文自然语言切分（严禁切破跨行 HTML 标签或混入 CSS/属性碎片），并提供降级双语 HTML 合成，供 `BilingualArticleBody`、`ArticleReader` 与 `SipShell` 共用。
utils/fonts.ts: OPEN_FONTS 收录 43 款开源/免费目录字体（与 font_catalog.rs 摘要一致，含 7 大分类、授权与说明）。catalogFamily 将 macOS 预览和重启加载统一为 Core Text 字族名。统一管理 5 套中文字体（含按需缓存）、英文字体搭配与字号偏移（`ENGLISH_FONT_OPTIONS`/`resolveEnglishFontFamily`/`resolveEnglishFontSize`/`resolveEffectiveBookEnglishFont`/`clampEnglishSizeOffset`）、本机已安装字体扫描缓存（`systemFonts`/`loadSystemFonts`）、导入字体原生注册（`registerCustomFontNative`/`syncCustomFontsToNative`）以及原生与 WKWebView 双端中英字体解析（`resolveFontFamily`/`resolveBookWebFont`/`resolveBookEnglishWebFont`）。
utils/tokens.ts: 导出五套四字界面主题 `SIP_THEMES`（默认「霜银琥珀」）、`applySipAppearance`（动态切换主题与浅色/深色/跟随系统）、响应式 `SIP_ACCENT` 与 `activeThemePalette`。Unified macOS layout geometry tokens (`TITLEBAR_SAFE_H: 36`, `TOP_BAR_H: 48`, `TRAFFIC_LIGHT_SAFE_LEFT: 84`, `COLLAPSED_RAIL_W: 80`, `TOOLBAR_BTN_H: 28`) and `NSVisualEffectView` vibrancy presets (`SIP_BACKDROP`).
utils/i18n.ts: 基于 NSH 原生 `nsh/i18n`（`locales/{zh-CN,en,zh-TW,ja}.json` 编译期类型安全词典）的多语言界面管理模块，提供 `SipUiLanguage`/`ResolvedUiLocale`、`SIP_UI_LANGUAGE_OPTIONS`（含原生自称 autonym）、macOS/Windows BCP 47 系统语种匹配（`matchBcp47ToSupported`/`resolveSystemUiLocale`）、响应式 `currentUiLanguage`/`resolvedUiLocale`、`applySipUiLanguage` 与类型安全 `t`。
utils/sidebarOrder.ts: 纯排序与侧栏拖拽命中计算模块，提供四维排序（`manual`/`unread`/`name`/`recent`）、分组与跨模态订阅成员桶排序、以及同组重排/跨组移入/移出分组的 `resolveSidebarDrop` 解析。
utils/sidebarVisibility.ts: 纯侧栏模块全量显隐规则（含 `linkImports`/`localFiles` 的 `auto` 空集合隐藏、`showHn` 继承 `showSocial` 与独立覆盖、空分区收起、`resolveFallbackChannel` 与隐藏/撤销补丁）。
utils/textHighlights.ts: 文档复用位置索引。只对相交范围上色。Pure TextViewDocument AST injector that paints saved user highlights directly inside article paragraphs with 4 palette colors and strips raw color tags for note cards.
utils/difficultWords.ts: 100% 离线难词与生词本回显 AST 注入器（`applyDifficultWordsToDocument`）及 8 级英文水平配置（`ENGLISH_LEVEL_OPTIONS`）与 `knownWordsTick` 刷新信号，始终在用户手动划线之后注入以避免覆盖。
utils/subtitleText.ts: 中文词边界（`Intl.Segmenter`）均衡折行与字幕标点清理（`tidyLine`、`splitCjk`、`pairBySentence`）。
utils/audioCues.ts: 由校准后的句子和原始词时间生成随听字幕句对。按字幕偏好排列。
utils/subtitlePieces.ts: 词级时间推进（`segmentProgress`）、字幕分片（`pieceAt`）、中文双行均衡折行（`wrapCjkLines`）、并发云转写空洞检测（`isLiveGap`）及直播/首映未开播识别（`isUpcomingOrLiveError`）。
utils/subtitleColors.ts: 视频双语字幕颜色色板、三套观影场景预设（经典白/学英语/影院黄）与对比度校验。
utils/shadowing.ts: 跟读模式词级比对（`compareShadowWords`）、通过阈值与智能停顿时长计算。
utils/labs.ts: 基于 NSH `Storage` 持久化的实验功能开关（`labsUnlocked`、`lockLabs`、`isLabEnabled`、`isQiaomuEbookEnabled`、`isNetBookSourcesEnabled`、`enableNetBookSourcesWithPasscode`、`setLabEnabled`，含同步写入后端 KV 的 `bypassBlueskyFilter` 测试开关、隐藏的 `qiaomuEbook` 乔木书库开关与校验口令摘要的 `netBookSources` 自定义网络书源开关）。
utils/desktopPlatform.ts: 统一 NSH 与 Node 系统名。独立于账户、书架和主题状态。
utils/desktopFiles.ts: revealFileLabel 统一文章与媒体菜单。按系统显示文件管理器和回收站名称。用 NSH 的 url 模块转换本地地址。
utils/exportPdfHtml.ts: 在正文前预留原生字体样式位置。生成无脚本 A4 HTML。按原文、双语或译文标注字幕句数。文章、精读、导读、双语字幕和问答共用文件名提示及错误文案。
utils/youtubePlayer.ts: YouTube 内嵌播放器 URL/HTML 生成器（`strict-origin-when-cross-origin` + `youtube-nocookie.com` 自动回退 + `YT.Player` 双向控制与进度消息解析）及原生流分步容灾与机器人校验识别工具，供 `MediaWorkspace` 复用。
utils/streamingMarkdown.ts: 流式 Markdown 实时自愈纯函数（自动闭合未完成代码块、表格、行内代码、粗体/斜体/删除线、残缺链接/图片与块级公式），供 `AiArtifactMessage` 全端流式问答复用。
utils/markdownTable.ts: GFM Markdown 表格拆分与单元格规范化纯函数（忽略代码围栏、兼容转义/行内代码竖线、`\<br\>` 换行与流式未完成表头保护），供 `AiArtifactMessage` 与 `ChatMarkdownTable` 消除横向滚动条。
utils/motion.ts: 统一按钮、弹窗、阅读和音视频专注过渡。尊重减少动态效果。
utils/streamingReveal.ts: 短追加即时显示。大分片在末次追加后至多四次追平。CJK 边界自适应流式吐字平滑控制器（`createStreamingReveal` / `advanceRevealLength`）与输入框打字降频信号（`markComposerTyping` / `isComposerTypingRecently`）。
utils/scrollFollowIntent.ts: 程序滚动保护窗、NSH/DOM 滚轮归一化（`extractWheelDelta`）、顶部锚定留白与 Cindy 首屏可见保护（`computeAnchorSpacerHeight` + `MIN_VISIBLE_REPLY_OPENING_PX`）、阅读位置恢复目标（`resolveReadingRestoreTarget`）、刻度轨激活轮次（`computeActiveTurnIndex`）、悬浮回底胶囊迟滞阈值（`shouldShowJumpToBottomPill`）与垂直滚轮/拖拽意图判定工具，防止字幕跟随与流式问答抢占用户手动滚动。
utils/chatInteractions.ts: 跨模态 AI 对话共享状态与纯函数工具（`createChatQueueState` 生成中排队与停止暂停队列、`formatQuotedFollowUp`/`clampQuotePreview` 回答划词引用拼接、`findChatMatches` 对话内检索、`createChatDraftStore` LRU 草稿表、`buildInterruptedReplyMarkdown`/`isInterruptedReply`/`CONTINUE_GENERATION_PROMPT` 中断与一键继续、长粘贴折叠 `shouldFoldPastedText`/`createPastedTextBlock`/`composeFinalPrompt`、`estimateChatContextUsage` 上下文容量估算、`buildMultiSelectPosterDraft` 多选长图草稿、`createPromptHistoryNav` 空框历史提问回溯、跨重启未完成恢复 `markChatInFlight`/`getInterruptedRecovery`）。
utils/auxiliaryModelHealth.ts: 后台轻量 AI 任务健康监控与熔断冷却器（区分配置错误立即熔断与运行时滑窗 3 次提醒/5 次 60s 冷却/单次成功清零，并提供 `resolveLightestEffort` 轻量思考档降级）。
utils/aiErrorAction.ts: 统一分类 AI 登录过期（`relogin`）与配置/密钥/额度异常（`configure`），过滤社交/视频平台登录错误与普通问答正文，输出可直达对应服务商设置的引导动作。
utils/videoSource.ts: 提取文章正文、节目字幕、书籍选文和当前章。超长文跨段采样。剔除来源链接的查询令牌。
utils/videoArtifacts.ts: 新建默认自由定制与自动匹配。手作、动画、摄影、粒子和印刷预设以完整动作提示为标识。保留既有首屏顺序。讲解视频和手动日报共用预设。日报单次选择不覆盖偏好。按次授权联网和配图。解析历史作品与发布素材。
utils/useChatVideoGen.ts: 按内容隔离后台视频与首镜预览。取消后忽略迟到响应。重试使用原任务配置。
utils/imageArtifacts.ts: 识别基于原图的创作请求。AI 问答生图围栏代码块（`sip-image`）序列化/解析、5 档画幅比例（`1:1`/`3:4`/`4:3`/`16:9`/`9:16` 含平台语义与微缩框尺寸）、8 套出版级信息图风格预设（默认 `swiss_editorial`，含三色色板与反丑化负面约束、旧风格 ID 迁移）、显式风格词与默认风格路由（`extractImageStyleFromText`/`resolveEffectiveImageStyle`）及跨三端持久化偏好。
utils/useChatImageGen.ts: 读图方案跳过正文拼接。文章、音视频与电子书三端共用的后台非阻塞 AI 生图调度 Hook（按 `targetKey` 隔离任务、同步 Activity Center、自动应用比例与默认/显式信息图风格并传给后端提示词导演、失败内联重试且不锁对话输入）。
utils/updater.ts: 按开关、安装权限和跳过记录决定下载。合并分片回调。Windows 手动查询正式版，使用 ZIP 完整包。统一更新决策、Beta 频道解析（`defaultBetaChannel`/`resolveUpdateChannel`）、传输速度/ETA 平滑测速器、版本跳过键、相对检查时间与分类错误诊断工具（原生内核更新优先于 TSX 增量热更、不吞网络/签名异常、实时字节/速率/ETA 进度、AbortError 识别与 GitHub Releases 兜底链接）。
utils/appMenu.ts: 下载和准备安装各设置一次菜单。macOS 原生顶部菜单栏（`Menu.setApplicationMenu`），响应式联动 `updaterState()` 与界面语言提供「检查更新… / 下载进度 / 立即重启更新」，同时完整保留系统标准编辑与窗口角色快捷键。
utils/threadLedger.ts: 对话与伴读按发送编号合并历史，保留已删除记录的边界。
utils/whatsNew.ts: 0.5.7 说明可选来源、原生 Markdown 修复和分组、划线与回复速度。0.5.6 说明图标、会话、图解、订阅与剪藏。按运行版本筛选离线说明。0.5.5 的五条说明与三端候选共用词典顺序。
store/walk.ts: 随机漫步抽取四类内容。文章与播客优先抽未遇内容，按阅读记忆加权。书摘先选书再选句。保留会话历史与双向游标。
store/navigation.ts: 区分同栏目的直接跳转。只保存检索条件、标识、行号与滚动位置。
store/saved.ts: 文章和音视频独立记录写入版本。跨写入的列表请求重读。侧栏与收藏页共用最新计数。
store/mediaReading.ts: 分开解析文章和音视频的可选标签。区分专注阅读与小画面。
store/appStore.ts: importTranscriptFile 导入字幕文件并保留上一版。读图结果只返回当前文章。灯箱按图片顺序保留各自的原帖。精读返回时仅恢复本次检索。推荐反馈只更新原列表。续页按快照消耗量前进。openRecommendationDetail 区分详情成功与缓存占位。读取并保存伴读布局。默认显示随听字幕。取消置顶失败时只回滚本次列表。forgetImportedFontSettings 清理正文、伴读和常用字体中的失效引用。收藏页按保存时间打开，文章可单独切到推荐。收藏写入同步当前项、列表、预览和预取副本。字幕和标签更新保留新标记。重扫和云同步后重查有效收藏。按原列表深度恢复阅读。单条退订返回成败。prepareToday 合并同时到达的启动预热与首页请求。记录切换前的阅读位置，复用原列表恢复设置前的状态。Reactive Solid-signal state store coordinating Readwise triage, filter-aware keyboard navigation with automatic next-page prefetch, paginated RSS/Social/Bookmarks streams (`loadOlderArticles`), live sidebar unread badge synchronization (`adjustSourceUnread`), universal channel/lifecycle reading heartbeats (`handleAppLifecycleChange`), batch subscription cleanup (`restorePersonalFeedsBatch`/`batchMuteSocialFeeds`/`batchMarkSourcesRead`), SubCast Media (deep-read/guide/chat), auto-draining bilingual title translation queue, `patchArticleContentHtml` cache sync, actionable AI setup & auth-expired re-login toasts (`notify`/`openAiProviderSettings`/`settingsAiFocusProvider`), Highlights (incl. `openHighlightFromCommand` deep-quote jump), Posters, Vocab, and Settings (with 4-pillar `resolveSettingsRoute` / `navigateSettings` deep-link & sub-tab routing).
store/bookStore.ts: SHELF_NOTES_KEY 供书摘读写和字体移除共用。addCatalogFont 保存已预览字体的实际字族。deleteCustomFont 移除导入字体后清理注册名。isRetainedFontName 保护同名预设和其他导入项。书架与侧栏透传拖放地址。无地址文件与选择器共用字节入口。增加 `trackBookProgressSave` 退出/切书进度落盘串行门禁、WebDAV 状态、手动/防抖自动同步、按需下载与释放缓存。importLocalBookFolder 供书架和设置批量导入本地文件并按书名匹配划线。Dedicated ebook domain store managing local Bookshelf items, 12 reading themes, BookReader state, Picker & Finder drag-and-drop (`importDroppedBooks`) & custom-font importers, `sip://book/` deep-link navigation, Calibre/Kindle modals, and 20 custom AI prompts.
components/: 原生界面、空状态与动效。文件职责见 [组件地图](components/AGENTS.md)。

store/readingProgress.ts: 保存全局进度显示偏好。阅读位置由各阅读器保存。
store/walkTranslation.ts: 提供查词原文。切换原文、译文或对照。按需补齐标题和摘要。

store/firstTouch.ts: 初见细品零配置体验状态与动作（全新用户离线零网络内置张小珺《商业访谈录》完整精读/导读/章节时间锚点/示范问答，一键直达精读、Lex Fridman 双语字幕与 48 款金句海报工坊，并持久化体验进度与目标伴读 Tab 切换信号）。
store/xBookmarks.ts: X 书签响应式状态、文件夹/忽略列表、双选删除目标与本机同步心跳监听。
store/recommendation.ts: 用原句或摘要记录偏好。校验反馈写入结果。按内容种类和编号防重。降权操作另按来源编号防重。
store/briefingSession.ts: 速览偏好按期次保留。重排后丢弃旧回执。原位更新同一期的缺译字段。保存期次、速览筛选和原位阅读前的滚动位置。
store/briefingAudio.ts: 全局常驻「今日早报」播客化口播稿编排与跨页续播状态（去机械报数、绑定每段原文 `articleId`、支持离页不中断播报与声文同步定位）。
store/updater.ts: 检查与下载共用一把锁。阶段与传输进度分开通知。全局单例自动更新状态机（后台不中断下载、每 6 小时静默检查、`installOnQuit` 退出自动安装、速度/ETA、跳过此版本与单并发防重入）。

utils/tagSuggestions.ts: 为标注提供标签候选和笔记投影。
utils/aiArtifacts.ts: 无围栏时跳过代码解析。解析对话中的图表。生成离线画布页面。
utils/hnSummaryStream.ts: 提取流式 JSON 中已就绪的讨论摘要。
utils/aiMemoryPrompt.ts: 生成伴读提示与记忆模板。表单回读与主题评分共用四语分段和标题继承。
utils/floatingPlayerPos.ts: 为悬浮播放器计算位置。
utils/storeSelectors.ts: 按条目标识订阅状态，避免整列字幕刷新。
utils/mediaContextMenu.ts: 本地原图支持路径和文件定位。图片与音频直接保存。视频统一打开下载窗口。随单集传入播放时间、字幕模式与上下顺序。
store/videoDownload.ts: 根据片源限定选项。切换行序、样本、字体时同步预览。确认后保留适用的下载偏好。
utils/downloadProgress.ts: 统一下载浮窗与任务中心的阶段说明。绘制字幕时显示已完成句数。
utils/kubaiIconsData.ts: 向 KubaiIcon 提供双色图标数据。
utils/uiTypography.ts: 定义全局界面字体预设（现代精密 / 人文书房）、中英等宽字族栈（西文严格优先于中文且不插入 `-apple-system` 抢占中文）与字号缩放归一化。
utils/ttsText.ts: 清理朗读文本。按合成引擎分句。
utils/highlightAnchor.ts: 同版正文按需构建折叠和宽松索引。生成选文锚点。原文修改后按位置和上下文重定位。
utils/ttsController.ts: 用本机路径往返封装音频地址。协调文章、精读和书籍的语音播放。
utils/articleFulltext.ts: 判断文章完整度。正文与媒体分别合并。已有视频和封面优先。HN 使用专用全文入口。
utils/clipsHub.ts: 识别剪藏来源并生成路径提示。
utils/noteMarkdown.ts: 规范显示时的换行和项目符号，保留代码块及存储原文。
utils/aiChatNotes.ts: 校验勾选消息身份。保存回执绑定原来源与会话。逐条保存保留失败项。AI 伴读微信式多选状态与笔记排版工具（过滤 `<think>`、压缩内置提示词、抓取 `[mm:ss]` 时间戳、单轮/合并/逐条保存格式）。
utils/quickPrompts.ts: 按伴读场景读取常用提示词，含 `/笔记` 多选对话斜杠操作。
utils/ttsCatalog.ts: 统一系统音色查询和旧引擎映射。按朗读配置提供模型和声音选项。

[PROTOCOL]: Update this header on change, then check AGENTS.md
