# store/
> L2 | Parent: ../AGENTS.md

knowledge.ts: 摘录、生词分开刷新。旧结果和错误不覆盖当前状态。按来源和编号索引原划线。
appIcons.ts: 合并挑战检查。串行恢复和选用。新图标按顺序入队。设置和应用内标志共享信号。
videoDownload.ts: 区分本地导出与在线下载。按播放器与片源恢复字幕和画质选项。共用字体下载请求。换句或换行序后丢弃旧预览。确认后才写偏好并执行下载。
commandSearch.ts: 未发起检索时跳过重置。只保存本地偏好。恢复联网时保护当前词至再次提交。失败来源使用当前语言。手动刷新保留旧结果。将来源错误映射到受影响的范围。全局检索按来源独立返回。跨来源去重，分区重试，按查询代次隔离旧结果。
selection.ts: 按顺序写入书内浮卡的标签与引擎偏好，以及划线记忆色（按已落盘状态去重、缺省暖黄 `amber`，提供 `resolveHighlightColor` 等初次读回就绪）。缺省打开离线词典。保存选文工具位置。冻结出处、译文和定位。向金句和生词提供同一份选文。
navigation.ts: 同栏目直达区分内容，返回未读时以相邻项定位。声明列表筛选（含 `LinkPlatform` 的 `local`）、与简报阅读目标。窗口内保存 32 次栏目切换。只记录标识、筛选值和阅读位置。另选栏目清空前进记录。
saved.ts: 收藏成功后提供来源、条目和操作状态。文章和音视频独立记录写入版本。跨写入的列表请求重读。侧栏与收藏页共用最新计数。
mediaReading.ts: 按各自的缺省值解析文章和音视频标签。保留全部开启与全部关闭。保存专注与小画面的临时状态。
assistant.ts: 清空前等待图片消息写入完成。保留点击的来源与记忆纠错版本。按会话重置消息账本。切换时拒绝旧回执。接入 `src/utils/threadLedger.ts`（`requestedAt` 对账、墓碑防复活、`sendKey` 延续）。独立保存回顾开关。编辑时暂停提醒。主动消息沿用界面语言。预分配稳定 `assistantMessageId` 衔接流式与落库消息并拉取 `sip-ui` 卡片状态。输入或修改历史后废弃预测。核对编号并丢弃迟到的选择。中断和完整回答共用文章、划线或词条例句的入口。中断回复保留已显示的片段。原句和作答重试复用轮次。普通提问由读者编辑后再发。提问行在等待时展示原句。历史从相邻短答恢复引文。对读按原顺序保留两段，重试和回跳沿用各自原句。流式导读和练习按界面语言回答。仅文章偏好附带展示的原句。限时选读与观点对照无需模型。区分选读与复盘空态。串行保存偏好。隔离问答、主动消息与练习反馈。偏好提交后显示重排结果。管理临时接班问候信号 `assistantHandoverGreeting`（原地替换、发送/清空/主动消息时自动收起）。
sipUiState.ts: 跨学习助理、文章、电子书、音视频四端的 `sip-ui` 卡片交互状态 Signal 镜像，支持 `contentHash` 版本门控、200ms 防抖 SQLite 持久化与 Preview/Commit 隔离。
appStore.ts: 设置重读仅接受末次结果。流式支持等长快照纠正。文章问答接入 `articleChatLedger` 与 `reconcileChatTurnsSnapshot`，防止迟到 `getArticle` / 预取覆盖在途提问或清空状态。读图回执在切篇和取消后不触发生图。图库逐图保留原帖。单篇精读区分搜索与作者预览来源。仅向返回的发现页传递本次搜索。前台抓取与预取按文章编号和链接更新正文与媒体。保留原有视频与封面。练习回执只交给主窗口注册的入口。练习保留待同步的书库版本。普通剪藏只提示。指定阅读请求按文章和划线编号打开。推荐直达等正文就绪后定位原句。列表独立加载。obsdoc 在本地文件夹打开。保存全部订阅的仅未读偏好。导航按原快照恢复。saveArticleDocNote 按文章串行写入。saveIndividualChatNotes 返回成功消息供重试筛选。推荐反馈只更新原列表。续页按快照消耗量前进。openRecommendationDetail 区分详情成功与缓存占位。subscribeSmart 返回订阅或单集标识，供原地剪藏后手动打开。分别保存文章和音视频的可选标签。隐藏当前文章标签时回到对话。保存伴读栏左右顺序。默认启用音频随听字幕。取消置顶失败时只回滚本次列表。forgetImportedFontSettings 清理正文、伴读、学习助理和常用字体中的失效引用。启动不检查 CLI 更新。Windows 后台只发现本机工具位置。导出后按系统显示文件定位入口。活跃下载缩短轮询间隔。过期响应不能重置进度。收藏页按保存时间打开，文章可单独切到推荐。收藏写入同步当前项、列表、预览和预取副本。字幕和标签更新保留新标记。重扫和云同步后重查有效收藏。全局直达先记录位置。同列表复用分页。跨栏目补齐至原页。单条退订返回成败。prepareToday 合并同时到达的启动预热与首页请求。仅在查询待执行或列表加载未完成时重启检索。已读和收藏写入按文章防重。文末续读校验操作来源和实际写入结果。切换栏目时保存浏览位置。从设置返回恢复列表与当前文章。文章与节目按末行 ID 续读。末行被删除时回退到有效偏移。保存会话内字幕栏显隐。节目首屏、翻页与后台更新共用分组查询。保护推荐会话不被过期的首屏响应覆盖。管理三抽屉侧栏与原地编辑模式（`sidebarEditMode`/`enterSidebarEditMode`/`exitSidebarEditMode`/`hideSidebarModule`/`resetSidebarModules`/`lastClipsTab`/`openClipsHub`/`toggleSidebarHiddenKey`/`hideSidebarKey`/`setSidebarHiddenKeysBatch`/`setSidebarSubGrouping`）及启动回退路由守卫，以及 YouTube 历史视频远端分页/全量后台拉取（`canLoadRemoteHistory`/`remoteHistoryExhausted`/`loadingRemoteHistory`/`loadingAllHistoryShowId`/`loadMoreRemoteHistory`/`startLoadAllShowHistory`/`cancelLoadAllShowHistory`）。缺失偏好回退到默认值。首次同步复用同一请求。visibleArticles 驱动翻篇、预取和当前列表已读。文章与问答状态按 ID 隔离。维护全频道文章流排序偏好（`streamSortMode`/`setStreamSortMode`/`rerankRecommendedStream`/`feedbackStreamArticle`/`queueArticleImpressions`）及 Session 快照分页；导出 `isProviderReadyInSettings` 并在 `syncChatModelFromSettings` 中自动越过未配置 Key 的旧服务商同步到就绪的默认引擎/本机 Agent；启动时同步扫描本机字体并原生注册已导入字体；管理置顶常用本机字体列表（`pinnedSystemFonts`、`pinSystemFont`、`unpinSystemFont`）与五套界面主题及浅色/深色/跟随系统偏好（`setAppTheme`、`setAppColorMode`、`toggleAppColorMode`、`initSavedAppearance`），按收藏、划线或笔记显示保存结果。跨全频道与前后台切换（`handleAppLifecycleChange`）强制刷盘阅读心跳且后台不虚增时长，阅读/切未读实时同步个人源、动态源与本地文件夹侧栏未读角标（`adjustSourceUnread`）；文章与收藏列表支持 `offset` 分页加载（`loadOlderArticles`/`moreArticles`/`pagingArticles`）及 `J`/`K` 按当前可见筛选列表步进预取（`navigateStream`），单源刷新免 `/bootstrap` 直更订阅计数，短摘要个人 RSS 仅后台单次补抓全文。按任务更新时间获取译文，核对单集和字幕版本；`openEpisode` 先置 `episodeLoading` 再写入乐观 stub 并同步后端迁移后的规范单集 ID。`selectArticle` 同步回写后端水合后的正文/摘要/阅读时长/`socialMetaJson` 并导出 `applyHydratedArticle` 供社交长文原位展开。 恢复后只刷新仍在打开的单集。停止后保留已有字幕。按名称跨五类订阅（乔木精选/RSS/动态/音视频/本地文件夹）统一索引分组成员，维护 `subscriptionOrder` 与侧栏四维排序/分组展开记忆（`reorderFeedFolders`/`saveSubscriptionOrderBucket`/`saveSubscriptionOrderMap`/`setSidebarSortMode`/`setSidebarExpandedFolders`/`moveSubscriptionToFolder`）以及书房「收藏」「知识本」最近激活标签页记忆（`lastSavedTab`/`lastKnowledgeTab`/`openSavedHub`/`openKnowledgeHub`），提供 `subscribedQiaomuSources`/`unsubscribedQiaomuSources` 与单体/批量改名移组退订刷新标已读操作，并提供 `searchLibraryFromCommand` / `openArticleFromCommand` / `openAmbientArticle` / `readerReturnStack` / `pushReaderReturn` / `returnToPreviousArticle` / `clearReaderReturnStack` / `pendingArticleScrollRestore` / `activeForYouReadingTarget` / `openEpisodeFromCommand` / `openHighlightFromCommand` / `pendingHighlightFocus` / `openDiscoverPreviewFromCommand` / `openDiscoverBookFromCommand` / `pendingDiscoverQuery` / `pendingDiscoverBookQuery` / `pendingDiscoverReturn` 供 Cmd+K 面板检索直达、记忆闪电原位跳转与多级返回栈滚动位置还原。混合节目分页。按本次选择发起转写。 启动直接加载信息流。使用指南由关于页打开。导航、文件夹订阅、未读数、文章与节目、全局图片灯箱状态与控制信号 (`imageLightbox`/`openImageLightbox`/`setImageLightboxIndex`/`closeImageLightbox`/`lightboxNavTick`/`lightboxActionTick`)、按需社交登录提示 (`socialLoginPrompt` / `tryPromptSocialLogin`，仅在未登录或明确会话失效时弹出)、静默开关 (`toggleMuteSocialFeed`) 与单篇链接剪藏直读 (`openSingleUrlInReader`)。维护摘录与生词状态。
bookStore.ts: 书架忽略过期结果。读书期间写入后再查书目。打开在线书前核对引擎、书源和目录。文件选择框支持 DOCX、ODT 和 RTF。从助理定位到书页或 CFI 前确认文件可读。导航前保留返回点。SHELF_NOTES_KEY 供书摘读写和字体移除共用。addCatalogFont 保存已预览字体的实际字族。deleteCustomFont 移除导入字体后清理注册名。isRetainedFontName 保护同名预设和其他导入项。拖放保留原始地址，在原生端解码。无路径附件和选择器共用导入流程。书架和阅读器共用 selectChannel。`bookCoverSrc` 同时附带 `coverCacheBust` 与 `metaUpdatedAt` 确保封面自愈后立即刷新。提供 `trackBookProgressSave` 串行门禁确保阅读器退出/切书时的异步进度落盘严格先于书架重读与 WebDAV 同步；支持自定义字体导入后即时原生注册与移除（`deleteCustomFont`）。返回原书时用金句位置初始化阅读器。复用原生书籍缓存。详情与书摘共用同一份全书热门榜。分章请求独立。管理本地书架与微信读书状态。按关联书 ID 合并展示两处笔记。
walk.ts: 文章与播客只抽未读或未听完项。按记忆加权，保留随机性。短暂复用书摘。原生层管理过期时间。与词卡共用生词本。按类型抽取。书摘先选书再选句，避开上本书。保留最近 40 条并以游标支持回看与还原下一条。

readingProgress.ts: 读取本机进度显示偏好。依次写入，失败时恢复最近一次已保存的值。
walkTranslation.ts: 提供查词原文、显示语言和摘要翻译请求。保护本地笔记。

transcription.ts: 从模型清单和服务状态生成转写参数。Cohere 使用 Sip 独立偏好。

playback.ts: 新句开始时立即结束前一句的停留。转发查找字幕动作。 有序字幕二分定位。乱序时顺序查找。接收 SipShell 的快捷键。区分单双击，跟踪系统窗口模式和全屏控制条。

study.ts: 对齐 PDF 和文本导出的字幕模式与句数。换算字幕时间，识别漏译，核对引用（受 `showCiteStamps` 控制，`T` 快捷键切换），解析章节，输出双语字幕。持有搜索、跟读（`shadowMode` / `shadowTriggerSignal`）与队列状态。
listening.ts: 接收原生播放进度，调度跟读（句末触发 `shadowTriggerSignal`）、循环、定时停止与续播。查词打开词卡时自动暂停，关闭后延时 300ms 防抖恢复（连续点查下一词不闪播），仅恢复因查词暂停的当前节目。
xBookmarks.ts: 仅最新状态请求更新 X 书签计数。维护 X 书签状态、文件夹筛选、忽略列表与删除确认弹窗，驱动删除与恢复流程。
activity.ts: PDF 任务仅在请求时传递字体。按来源和标题隔离 A4 导出状态。保留任务、来源和保存位置。PDF 文件不归入 AI 图片。旧记录按本机文件管理器显示位置。任务行与浮窗按下载开始时间排列。两处同步显示阶段与百分比。统一「生成产出」与「后台任务」状态源，聚合后端异步任务（含转写/翻译停止回调）、前端追踪任务与 SQLite 持久化历史（含磁盘富化 `previewUrl`/`fileSizeBytes`/`durationSec`/`aspectRatio`/`hasKit`/`fileExists`），导出 `isDeliverableActivity`、`cleanDeliverableTitle`、`formatActivityMessage`、`dismissActivityEntry`、`clearTaskActivities` 与智能 Tab 路由 `openActivityCenter`。
aiMemory.ts: 透明可编辑的 AI 阅读记忆（MEMORY.md）状态与持久化封装。
featureTips.ts: 持久化语境式轻提示已关闭状态（`dismissedTips`）。
updater.ts: 外壳查询失败时保留空版本。手动和后台检查遵守同一下载偏好。会话内合并偏好读取。updaterPhase 隔离进度刷新。下载后进入不可取消的安装准备。Windows 手动查询正式版，使用 ZIP 完整包。全局单例自动更新状态机（与页面卸载解耦、NSH 单并发锁、每 6 小时静默周期检查、自动后台下载与 `installOnQuit` 退出静默安装、Stable/Beta 频道切换、平滑下载速度与 ETA、跳过此版本持久化、分类错误诊断与断点续传重试）。
agentUpdates.ts: 保存本机目录。仅在设置页手动检查更新。逐个工具记录执行状态和诊断日志。
briefingVideo.ts: 今日细品视频早报与实时画报状态及三级预热调度（L1 静默原图预热、L2 每日至多一次自动预制护栏、L3 非阻塞后台制片轮询与活动中心联动）。

recommendation.ts: 用原句或摘要记录偏好。校验反馈写入结果。按内容种类和编号防重。降权操作另按来源编号防重。
briefingSession.ts: 速览偏好按期次保留。重排后丢弃旧回执。精编断开时仍请求补译。换篇后续译。仅合并同一期同文章的译文，保留阅读顺序与已读状态。目录和逐篇阅读沿用进入前的分组及筛选顺序。原位阅读器与简报共用期次和进度。写入失败只还原本次的文章。
briefingAudio.ts: 按原文切分早报口播。切换页面时保留播放进度。
globalAudio.ts: 全局播客音频单例（支持原地时间戳跳转不重开、解析加载态、倍速切换、离开 MediaWorkspace 自动交接至悬浮条、与早报及朗读 TTS 互斥、保留返回栈回到详情页）。
epubBasket.ts: 收集文章与转写章节。向制书对话框提供章节顺序。
globalHud.ts: 按主窗口焦点和应用状态选择提示（透传可选 `action`）。按键时确定目标屏幕。回到前台时用结果替换桌面进度。支持悬停暂停/恢复倒计时（`pauseGlobalHudTimer` / `resumeGlobalHudTimer`），带操作按钮时默认延长停留至 5.5s。
firstTouch.ts: 保存初次体验进度。把示范节目送到指定伴读页。

[PROTOCOL]: Update this header on change, then check AGENTS.md
