# ext/sip-native/
> L2 | Parent: ../../AGENTS.md

src/macos_app_icon.m: 主队列绘制带透明边距的 Dock 图标。
src/app_icons.rs: 首次启动划定新挑战起点。按来源、颜色、单集和本地日期结算图标。
Member list
src/ai_card_state.rs: 保存学习卡片状态和与原文的绑定。按内容版本批量读取。
src/origin_guard.rs: 本机回环 HTTP 统一 Host / Origin / Sec-Fetch-Site 守卫（配套 `origin_guard_cases.json` 共享用例），防 DNS 重绑定、跨端口 CORS 与扩展越权访问 `/mcp`。
src/rearview.rs: 封闭词表、分钟级 UTC、单调降级回执（`✓`/`!`/`?`）与零上传通道的本地匿名足迹账本（接入 Sip Doctor 与 `/diagnostics/rearview*`）。
src/perf_baseline.rs: 仅测试构建加载的 SQLite `EXPLAIN QUERY PLAN` 索引护栏与 p50/p95 合成延迟基线。
src/book_kindle_smtp.rs: 原生 TLS/STARTTLS Kindle 邮箱推送与 EPUB 章节/UTF-8 发前体检（防 Amazon E999 退信）。
src/weread_upload.rs: 原生微信读书网页扫码登录（支持 OTP）与腾讯云 COS 直传个人电子书（与官方划线同步解耦）。
src/book_plugins.rs: 中立通用 OPDS 1.2 目录客户端与 sip-book-plugin/v1 外部命令行书库插件框架（SHA-256 校验、零 shell 拼接、隔离下载目录）。
src/book_ocr.rs: 按书籍编号读取 PDF。macOS 识别指定页并预取下一页。
src/macos_vision_ocr.m: 从 PDF 首页生成 JPEG。PDFKit 绘制书页。Vision 返回文字和行框。
src/macos_media_session.m: 把朗读状态送到系统媒体控制器。
src/everyinfra.rs: 使用独立 45 秒客户端、断连重试与直连兜底查询内容和订阅，并返回中文错误原因。缓存结果十分钟。
Cargo.toml: 三端通过 unicode-normalization 归一化助理检索文本。助理和阅读器共用 markdown-rs 1.0。三平台共用 unicode-segmentation 1.14 切分原句。macOS 用 objc2-app-kit 读取 NSEvent。macOS 用 read-fonts 解析打印字体。lopdf 与 unicode-normalization 修正系统字体检索。Hyper 提供本机 HTTP/1 服务。html-escape 解码已知 HTML 排版实体。Windows Shell 提供文件定位和回收站。libloading 加载本机引擎。tempfile 隔离临时目录。链接仓库内嵌的 `ext/subcast-core` 核心库，彻底摆脱外部兄弟目录依赖。 Native nshm crate manifest linking nsh-core 0.9.0, bundled subcast-core, SQLite, HTTP, XML, notify FSEvents watcher, and Tokio runtime.
build.rs: 编译 Dock 图标桥接。会话检索链接 NaturalLanguage。macOS 链接 Vision、PDFKit 和 MediaPlayer。优先读取发布目标版本。仅在未指定时跟踪 nsh.json 中的版本。仅在 macOS 编译麦克风授权、Cookie、PDF、WebKit 视频和原生分镜桥。跟踪画布与角色头文件变化。链接 WebKit、AVFoundation、CoreText 等系统框架。
assets/hackerbooks.bin: 由打包脚本生成，不提交。默认保留全量 15,362 本书目、榜单与话题索引；单本详情与封面首次浏览按需缓存。
assets/starter-books/covers/catalog.json: 记录六张封面的来源、许可与哈希。
src/hackerbooks.rs: 离线读取精简目录与榜单；单本详情（`fetch_detail`）与封面（`fetch_cover`）首次浏览按需拉取并永久缓存本地磁盘。
assets/independent-blogs.json.gz: Gzip-compressed offline catalog of 2,010 independent blogs, newsletters, and engineering blogs (Chinese + Global, merged from chinese-independent-blogs, TelaRead Discover, HN Popular Blogs 2025, BestBlogs, engineering-blogs, awesome-tech-rss, awesome-rss-feeds) with RSS URLs, descriptions, and tags.
assets/bestblogs-wechat.json: 375 BestBlogs free WeChat Official Account RSS feeds with curated 1-sentence Chinese introductions.
assets/qiaomu-source-descriptions.json: 201 Qiaomu Featured source descriptions (132 WeChat, 35 Podcasts, 19 Newsletters, 15 Blogs & News) embedded for instant offline lookup.
src/font_assets.rs: 内嵌压缩默认霞鹜文楷（`wenkai.ttf.gz`），并提供四套可选内置字体的按需镜像下载、SHA-256 校验与本地缓存，供原生界面与阅读器共用单副本。
src/font_catalog.rs: 固定三款 ButTaiwan 字体的版本、大小和 SHA-256。单款预览只存一份已验字节。添加成功释放预览。
src/book_fonts.rs: 本机文件与开源字体按内容入库。保留旧名。同名不同内容编号区分。按受管路径读取和移除。
src/lib.rs: 图标接口只向桌面开放。注册伴读取图模块。注册 Pinterest 来源解析。/social/pinterest-boards 只向桌面返回候选画板。SipEngine.request 单独分发语音输入。通用路由不暴露麦克风输入。注册正文媒体解析与回归。注册选文偏好和隔离反馈测试。shortcutPointer 只向 NSH 返回屏幕坐标。注册 book_fonts 和 font_catalog。注册书籍入库模块。为诊断、MCP 与 CLI 提供 APP_VERSION。注册 rss_xml 和 rss_bookmarks。注册 rss_unsubscribe。声明 activity_history、card_ai、system_fonts、study、http_client、shadow_rpc、pdf_export 与 hn/hn_discussion/weibo/xiaohongshu/zhihu 模块。 转写子进程在窗口启动前分流至各自引擎。 NSH #[native_module("sip-native")] entry exporting SipEngine.request(route, body).
src/activity_history.rs: 清空任务只移除 PDF、下载和普通任务记录。使用本机文件管理器显示产出目录。SQLite 持久化后台任务和 AI 产出。`/activity/*` 提供历史、清理、回填和目录定位。按清理水位扫描 `generated-videos/` 与 `generated-images/`。跳过带 `.pending` 的视频目录。
src/ai_notes.rs: /ai/refine-note 提炼三类伴读的勾选消息。完整保留原文引用。空消息或超出输入限制时拒绝请求。移除推理块，返回笔记标题与 Markdown。
src/ai_memory.rs: 引导式 AI 阅读记忆生成器（`/ai/memory-generate`），采样本机订阅源、书架藏书、视听节目与近期金句足迹，结合用户勾选的话题/降权/风格偏好与旧版 `MEMORY.md`，由已配置模型生成兼容推荐引擎的规范中文 `MEMORY.md`。
src/bilibili.rs: 播放和指定画质下载共用地址解析。原生 B 站视听引擎（WBI 签名与纯 Rust MD5、WebKit `SESSDATA` 登录态校验、我的关注列表分页导入、UP 主与单视频 WBI 搜索、UP 主投稿 Feed 订阅/刷新、单视频导入、本地代理 MP4 播放流、B 站官方/AI 字幕拉取与 DASH 音频下载供 ASR 转写）。
src/local_media.rs: 本地音视频受管资产引擎（APFS clone/原子复制托管与仅引用模式、SHA-256 快速内容指纹去重、后台 ffmpeg 时长与缩略图探测、`hlsproxy::local_file` Range 回环播放、原生系统多选文件选择器、重新定位与 Finder 定位、托管磁盘统计）。
src/generic_media.rs: 通用 yt-dlp 长尾站点视听策略（SSRF/参数注入防护、`--ignore-config --no-playlist` 安全探测、按站点隔离的 0600 临时 Cookie jar、三层自动流路由：Progressive MP4/音频直通 → HLS 动态安全白名单代理 → 720p 限流缓存下载，及 ASR 音频提取）。
src/ted.rs: 从媒体资料目录解析 FFmpeg。Windows 以 WebView2 同步片单。原生 TED 视听与双语字幕引擎（`ted.com/talks` 最新演讲订阅与登录后一次性自动同步、`ted.com/talks/<slug>` 与 `/topics` 解析、明文 GraphQL `viewer` 真实登录态复核、独立原生 OAuth 窗口配合 Google/Apple/邮箱登录、主题浏览与关键词搜索、离屏 WKWebView 我的片单 JSON.stringify 只读导入、HLS/MP4 代理播放流、官方英中双语时间轴对齐直取与本地音频提取）。
src/youtube.rs: 原生 YouTube 账号与搜索扩展（复用 WebKit Cookie 会话与离屏兜底实现「我的 YouTube 订阅频道」一键导入，以及频道/单条视频双模式搜索直达 MediaWorkspace）。RSS 不可用时用频道页 / InnerTube 兜底未订阅频道预览（`preview_channel_fallback`），并解析新版 `lockupViewModel` 视频卡片。
src/system_fonts.rs: 使用 `cosmic_text::fontdb` 扫描本机已安装字体，解析中/英家族名、按用户自装与 CJK 支持度分级缓存，并提供受白名单约束的本地路径查询供 WKWebView 安全加载。
src/http_client.rs: 5 秒 TTL 动态系统代理感知 HTTP 客户端中心（对接 `subcast_core::net::effective_proxy`，`socks5`→`socks5h` 远端 DNS、`NoProxy` 与失效缓存刷新），供 RSS、社交、WebDAV、书籍刮削与卡片绘制共用。
src/voice_rpc.rs: 首次授权后等待稳定前台。超时和取消不开麦。桌面专用 /voice/ 按令牌隔离录音与取消。自定义地址变化后换用新的服务标识。先关麦再识别。只将非静音送入指定引擎，结果只返回文字。
src/macos_embedding.m: 串行读取系统句向量。没有模型时返回零。
src/macos_microphone.m: 向调用方区分首次弹窗和已有权限。首次请求麦克风授权。在主队列观察前台与焦点状态，录音线程只读状态。
src/shadow_rpc.rs: 暴露 `/media/shadow/{status,start,level,clear,hear,stop,open-mic-settings}` 接口，桥接 `subcast_core::shadow` 本地与云端（DeepSeek/豆包/OpenAI）跟读打分。
src/macos_pdf.m: 在隔离环境等待打印字体就绪。macOS Objective-C 离屏 `WKWebView` + `NSPrintOperation` A4 PDF 渲染桥接（禁用页面脚本、44pt 页边距、主队列安全释放与 30s 超时保护）。
src/briefing_video.rs: 预热日报素材。按日期启动制片、查询版本和导出封面。将本次风格与复用请求交给 briefing_video_reuse。
src/briefing_video_reuse.rs: 新建用日报预设快制或按单次风格自由定制。重绘校验单次选择。重绘、重做与换画幅保留原片身份。
src/video_gen.rs: macOS 和 Windows 开放创建任务。`/ai/video-{start,status,cancel,export,reveal}` 的任务入口。按编号返回进度、预览和成片路径。
src/video_pipeline.rs: `run_video_pipeline` 为分镜与舞台传入同一创意偏好。按渲染方式选择日报指引。录制时传递制片动作。记录阶段耗时，验收后写入成片记录。
src/video_output.rs: 统一录制、验收和交付。按出错时刻补画一镜。修复失败后核对制片动作。换风格时禁止用内置舞台替换全片。
src/video_director.md: 指导原生分镜选题、取证、艺术定调和复核。由 video_editor 编译进提示词。
src/video_direction.rs: 自由分镜让观众亲历转折。按本次媒介说明点群、透镜和印版工具。自动匹配由导演选媒介。口播保留分类与比较基准。StageBrief 传递风格、实测起音与逐格表演方法。竖屏配音片用近景表现纵深。区分实物字与外加标注的出场时机。数据比较保留参照物并区分基线。读数逐帧对应原条件。空间图表核对文字朝向和曲线升降。带字物件在进出场时整组避开字幕。移动背景检查读字对比和留白。重复原话按完整短语或出现次数定位。带图镜头保留取景。无图旧稿的笔记另列备查，脱离重绘时间轴。
src/macos_video_figure.h: 用关节姿态和步态绘制原生线描人物。macos_video_studio.m 传入脚底坐标与动作。
src/video_editor.rs: 提取正文。自由创作分开记录事实和拍法。每张配图重述全片所选媒介。校验引用、数值和素材。早报按条目绑定图片和片尾。
src/video_prompt.rs: 仅自由创作且未指定风格时引导选拍法。日报共用素材隔离要求。仅快制采用新闻板式。自由舞台沿用所选媒介。镜号兼容非负整数，写回字符串。screenFacts 保存可选事实。visualBeat 保存拍法。定义素材、全图意图与封面时刻。`ReviewFrames` 统一抽帧时刻和原镜号。
src/video_inference.rs: `run_video_llm` 调用流式模型，响应取消与超时。可选视觉模型审阅镜头拼图。
src/video_research.rs: 仅用获准公开的关键词检索维基百科、Crossref 和 Europe PMC。返回编号摘录。`research.md` 记录来源与素材许可。
src/video_commons.rs: 按域名和许可筛选 Wikimedia Commons 素材。仅收录符合条件的公有领域或 CC0 文件。FFmpeg 离线截取无声短片。
src/video_assets.rs: 配音时补绘缺少画面的镜头。配图沿用分镜动作与全片美术方向。将原文图片、可选生成图和本地字体写入任务目录。
src/video_review.rs: 录音前检查主副语言。`reconcile` 对照原文和检索资料校正论断、画面事实和冲突的拍法。保留原镜顺序。
src/video_speech_track.rs: 同一音色最多并发合成四镜。按实测音长和停顿排镜。无声模式单独估时。
src/video_alignment.rs: 启用且已安装强制对齐时，按镜分窗匹配原词起音。校验失败的镜头保留估时。
src/video_audio.rs: 合成立体声转场音效与氛围声。混音时随旁白压低背景音乐。输出时按帧数固定音轨终点。
src/video_reuse.rs: 换画幅、重拍、换风格与精修复用旧素材和混音。保留人声校准起音。改稿或缺配音时重新录音。
src/video_studio.rs: macOS 原生渲染最多并行编码三镜。按绘制代码、镜头内容与帧数复用缓存。先输出首镜预览，再合并全片与音轨。
src/macos_video_canvas.h: 计算标题与图片边界、取景和纸色渐变。提供 sRGB 绘图和字色校正。
src/macos_video_layers.h: SipStudioPlate 的图层绘制。向量图避让文字。插图和媒体使用画布边界。
src/macos_video_studio.m: `sip_studio_clip` 编排标题和双语时间窗。跨画幅时保护原图。合成图层后编码 H.264。单独绘制封面。
src/video_custom.rs: `design_stage` 按 StageBrief 生成或重绘舞台。作品卡只用风格短名。新稿启动失败时本机复检一次。复检不通过仍走原修订流程。预检和录制共用 check_full_fallback。换风格缺少可用新稿时保留原片并返回原因。StagePreview 合并补画并复检故障时刻。录制页沿用所选稿的标注、投影与标牌规则。
src/video_stage_startup.rs: 只为单个严格模式脚本生成候选稿。修复个位数前导零和浏览器对象同名绘图函数冲突。为 Math.exp 的完整负二次或负四次幂补括号。跳过复合运算。原稿取舍由 WebKit 逐镜预检决定。
src/video_stage_audit.rs: 区分时间轴未启动与采样失败。记录失败采样序号。比对可见文字与分镜。核实多帧重复的日期和计量疑点。单独传递本稿的标注、投影、标牌与曲线对读规则。
src/video_captions.rs: 按起音配对完整语句与分句停顿。逐行译稿先核对原话句界。旧稿按唯一原话或唯一问句定位。自由舞台与 SRT 共用切点。舞台为未配对长单句保留整句、分段和尾标点。
src/video_caption_pairs.rs: 按实测起音对齐逐行译稿。按原话句界保留短问答。单句多译文须核对分句和阅读时长。缺少可靠对应时交还原切分逻辑。
src/video_stage_runtime.rs: 绘制前结束静态图案复核。定位时保护渐变淡出。在作者脚本前注入 `SipStage` 轨迹、点群、透镜、印版与图表。只给可见字幕预留空间。转义标注、投影、标牌、曲线对读规则与图片数据。补画层记录镜号。
src/video_stage_runtime_tests.rs: 验证图案脚本包住作者的初始化。核对补画素材与脚本转义。
src/video_stage_matte.js: 只在画稿初始化时复核离屏图案铺色。出现等透明度灰纹矩形时保留原轮廓与阴影。首帧前撤销。
src/video_stage_fade.js: 独立画布试绘近透明渐变。只在复现白闪的引擎临时校正画笔。保护擦除蒙版与实色。主画面不取色。
src/video_stage_seek.js: 只在录制出错时试绘同镜前后时刻。两侧都成功才在一帧内重采样。
src/video_stage_media.js: 对要求全图的本地图片校正取景和推近边界。其他镜头恢复原样。
src/video_stage_text.js: 保持已验证退场标题的位置，不移动下一镜的新标题。逐字题注共用局部位移。整组按画框与字幕边界淡出。成组彩色图例保留原色，在字下按画布像素绘制柔和暗边。在独立画布检测填字与描边的渐隐。只对受影响画笔修正模糊阴影下的实色透明度。给明确字体族前的两位裸字号补 px。复原误填的宽度和成对写反的字号与字色。同帧相邻同字阴影共用复原字号。单位按字形共同高度避让斜切数字。拼图和录制按时间窗、位置和原色匹配角标。将边注位移换算成绘制坐标。逐镜控制移动标注淡入和顶角旧字退场。按独立保存区间识别多行投影。排除正字的倒影和纯翻页缩放。围绕局部中线同步转正图表和文字。图注按实测交接点平滑恢复原色。只对不透明细字补偿笔画。按底板路径、底色和横坐标匹配标牌。压缩纵向行程，整组等比收远。绘制结束后还原画布原型。
src/video_stage_materials.js: 透镜在独立画布上按焦点采样。印版对透明轮廓附加弧线或网点。各版按作者的顺序叠色。
src/video_stage_particles.js: 作者给定两端位置、颜色和曲线控制点。按绝对进度投影三维粒子。按景深分配亮度。共用离屏图层。无 WebGL2 时，先按固定编号分层抽样，再剔除画外点。
src/video_stage_trace.js: 从预检中的同列行名定位成对曲线。复核口播起音、静止画面和共用横轴。用单精度对齐浏览器返回的线宽。录制时核对本帧路径，在同一横坐标沿原线移动。只在预检缩读画面。
src/video_stage_clock.js: `shot` 定位当前镜，原话默认取首次。`time` 优先使用指定次数。重复词未指定次数时，按镜内进度选择最近实测起音。缺实测保留首次。`track` 用保形三次插值维持跨镜速度。
src/video_storyboard.js: 用分镜和本地插图补画指定镜头。其余镜头保持原时间轴。无可用舞台时绘制全片。
src/video_caption_hud.js: 自由舞台逐帧绘制字幕和进度。主字幕按首字起音整组点亮口播比例、小数和带单位数量。长数词跨行共用同一高亮时段。缺完整起音时保留估时分词。未配对的长单句先试排整句。超限时按两种语言共有的唯一停顿和实测起音试排。译文超过两行或合排超高时保留原分段。双行拉丁字母译文按实测词宽保护专名和数量。仅在原框内调换断行点。字体加载后重测。译文退场时保留主字幕基线。
src/video_stage_lettering.js: 按原局部坐标识别跨镜等距题注。字幕多次遮挡时试绘同一位移。核对底色、边界和相邻文字。失败保留告警。
src/video_stage_collision.js: 复查固定图名与成组标题叠字。首句仅擦边时，另验后半镜换字。按实测字形上移标题和换字说明。用原画笔复测落点、底色、笔画和跨镜退场。
src/video_stage_audit.js: 为标题复画提供帧数和取色预算。实测字幕并为逐字题注提供复画。原有预检优先。用剩余取色预算核对静止双曲线。按画笔和字色的合成透明度采集文字。时间轴未载入时只解析内联脚本。区分语法错误和浏览器名称遮蔽。预检记录失败采样与排版问题。跨时刻复核字幕遮挡和离屏纹理灰底。顶角配色经三帧核对，跨镜时复核转场。下角独立边注用剩余预算补采至多 12 帧。五帧确认同一处留白才平移。每次预检最多读 12 次贴图和 64 次局部底色。跨镜图注与彩色图例共用剩余取色次数。标注、投影和标牌复测不取色，共限 36 帧。复核两次停靠和一次真实字幕遮挡。实测双语留白。仅同步且分离的标牌可成对调整。底板与文字共用变换才调整轨迹。三次命中同组镜像读数才校正投影。顶角交接至多占 12 帧。独立短注在三帧原位叠印才报修。移动标注离开固定短注后才显字。
src/video_stage_contrast.js: 复测失去反差的跨镜图注。另验亮色图例和同列说明的字位及底色。按行缩取落笔前的底图。三帧核实字位。底色跨越明暗时复绘交接点。先按输出像素限制加粗幅度。两类检查各自每镜最多合读四次。图例先为整批补采留足预算。
src/video_windows.rs: WebView2 在离线目录按时间轴预检和录制。隐藏系统滚动条。逐帧校验像素尺寸。PNG 直接送入 FFmpeg。
src/video_webkit.rs: 两端预检都加载图名与标题叠字复核。为 macOS 和 Windows 组装同一份预检、图注和逐字题注脚本。共享 FFmpeg 编码器与脚本错误。macOS 多窗口录制。Canvas 单窗口绘制。按实际写入帧统计重采样。
src/video_frame_pipe.rs: 后台按序写入 FFmpeg。跨窗口逐字节比对首尾帧与整秒帧。核对总帧数。
src/macos_video_render.m: WKWebView 等待换镜图片解码。按进帧判断停滞，逐帧限制重载次数。编码排队时保留窗口。后台提交 RGBA 帧与重采样标记。
src/video_delivery.rs: `inspect` 解码成片，抽查镜头中点和音轨峰值。`deliver` 将单片 DESIGN.md、script.md、封面、字幕、旁白、分镜、来源、文案和检查结果写入 `kit/`。
src/desktop_release.rs: 核对 GitHub 最近正式版的 Windows 文件名、地址、上传状态和大小。
src/desktop_process.rs: 在 Windows 关闭后台工具的控制台弹窗。保留同步和异步管道。
src/desktop_files.rs: 兼容旧版带前导斜线的 Windows 盘符。设置和保存共用同一个系统下载目录。按盘符列出 Windows 可移动磁盘。下载共用安全文件名和防覆盖复制。转换 file URL 与原生路径。定位文件和目录。校验订阅文件边界后调用系统回收站。经文章删除路由核对源文件和列表记录。
src/pdf_cff.rs: 在 macOS 打印副本中统一 CFF 字形编号与 CID。多码共用字形时优先保留原文编码。
src/pdf_fonts.rs: 只嵌入内置字体和 book_fonts 核验的导入文件。系统字体只引用名称。英文偏好单独作用于拉丁文字。macOS 时间戳保留原数字。
src/pdf_text.rs: 核对原文后修正系统字体的康熙部首映射。只追加 ToUnicode。保留页面绘制指令。
src/pdf_export.rs: 将表格 CSV 写入下载目录。以导出时的字体排版。macOS 暂存前校对系统字体。Windows 回归核对 PDF 字体名。串行导出 A4 PDF。分发至 macOS 和 Windows 渲染器。批注副本并发保存也不覆盖原件。
src/windows_reader.rs: Pinterest 等白名单站点复用 Sip 登录会话。公共正文在隔离目录中执行 Defuddle。只对当前站点轮询就绪状态。测试覆盖空闲与中断的预连接。
src/windows_webview.rs: 在专用 STA 加载隔离或指定配置的页面。禁止弹窗、下载和宿主对象。关闭渲染器后释放配置目录。
src/windows_pdf.rs: 检查内嵌字体状态。用隔离的 WebView2 在 STA 打印 A4。校验完整性后写入下载目录。
src/pdf_layout_model.rs: 按需下载与 SHA-256 校验 67MB `PP-DocLayoutV3-FP16-ONNX` 本地深度版面模型（`/pdf/layout-model/{status,ensure}`）。
src/browser_reading.rs: 核对批量保存的回执、来源和本地文件。通过回环核对短摘录、代码缩进和首发时间。验证重存剪藏补齐视频并保留批注。用网址索引预选路径，再核对大小写与查询串。剪藏绑定同页全部未关联网页划线。事务内按原译文换译。保留定位、标签与批注。用原文前后文区分重复引文。测试从真实 Chromium 扩展剪藏。验证助理抽题、指定练习和回跳。
src/learning_assistant.rs: 按会话生成摘要与记忆回执。当前会话独立读写消息和摘录。主动短聊附上标题、原句和站内入口。九位助理共用对话原则与按需学习回顾。按原句反馈返回另一篇未读文章。追问保留原文入口与答题时的前后文。选读卡保留原因编号和原词。汇合助理状态、用户偏好、剪藏和文章原句对照及问答。按真实阅读行为给出主动建议。
src/learning_assistant/: [助理模块](src/learning_assistant/AGENTS.md)按阅读时间、记忆和反馈选择下一步。正文、推荐卡和工具共用多语站内预览。入库前分离本轮追问预测。对读分开核实两段引文。按学习轮次复用已保存的短答。重试可更换模型和流编号。
src/router.rs: /assistant/search-sessions 返回带原消息编号的问答。/assistant/session 新建或恢复助理对话。分发书库插件、传书、术语、批注与读书笔记导出。Pinterest 搜索和关注列表由本机读取。文章问答转发本轮创作意图。/social/pinterest-session 仅返回会话标记与窗口状态。网页全文返回正文、视频与封面。分发同主题续读、助理问答、划线原文定位与复习动作。桌面休眠时只取主动打开请求。转发独立社交登录窗的会话编号。交由推荐模块写入偏好并刷新画像。/wechat/circuit-status 只读进程内冷却秒数。 /export/pdf 传递本次导出字体。简报首屏支持 deferTranslation。/fonts/catalog/{preview,add} 分开预览与入库。/agents/detect 支持后台发现。通过回环连接实测 MCP。发现目录沿用首屏接口。可选 offset 读取后续页。回收成功后才移除本地文章记录。分发单集下载选项与导出。/saved/counts 分库取数。/rss/bookmark 共用预览保存入口。将 issueDate 交给当期换篇。将 afterId 交给最新列表查询。将节目筛选字段交给 episode_query。校验音视频分组 ID，空分组返回空页。`/agents/pool/shutdown` 在退出时清理本机 Agent，保留翻译任务状态。后台预取关闭 markRead。按文章 ID 标已读。入库后再统计未读数。`/rss/article` 移除短摘要个人 RSS 的同步整源重拉阻塞以保障本地亚毫秒直出；`/rss/articles` 支持 `offset`+`hasMore` 分页；`/rss/personal/refresh` 与 `/social/refresh` 直接返回 `personalFeeds`。暴露 `/fonts/system`、`/fonts/builtin/{status,ensure}` 与 `/books/font/{import,delete}` 字体端点；将高并发只读查询切至 `state.rss_read()` 只读池。将 /media/study 交给 study 模块。注册 `/media/shadow/*` 跟读打分与 `/export/pdf` 原生 A4 PDF 导出端点。 恢复字幕时排除同一集的转写和翻译。分派缓存读写与转写控制。接收分组排序（含 `/rss/folders/reorder` 与 `/rss/subscriptions/order`）与分页参数。注册 `/article/bilingual-translate` 段落批量双语翻译端点、`/rss/personal/restore` 订阅撤销恢复与 `/rss/sources/batch-read` 批量标已读、`/social/jike-following`、`/social/jike-video`、`/social/weibo-following`、`/social/weibo-video`、`/social/weibo-hydrate`（及 `/rss/article` 微博截断长文自动按需水合）、`/social/zhihu-following`、`/social/xhs-hydrate`（及 `/rss/article` 小红书存根按需水合）与 `/hn/*`（榜单、讨论缓存、AI 总结、评论翻译）端点。提供 `/ai/stream`（支持 `offset` 增量 delta）队列状态、`/ai/cancel` 任务取消与 `/agents/models`、`/agents/pool/{status,reset}` 路由。 JSON-RPC route dispatcher connecting TSX UI calls to RSS, HN, Discovery, and Media/AI handlers. 微信读书按 bookId 取简介与目录，按 chapterUid 取热门榜。
src/state.rs: 临时预览按编号与链接补齐订阅媒体。下载任务附带精确字节、速度与起始时间。持有当前媒体库的标题快照。打开单集库后注册快照触发器；`#[cfg(test)]` 下 `sip_data_dir()` 自动隔离至进程独立临时目录并跳过旧库迁移/文件监听/MCP 端口占用，杜绝单测污染真实用户库。Process-global Tokio runtime, SipRssDb WAL 读写分离连接池（`rss_db` + 3 只读连接 `rss_read()`）, SubCast CoreCtx, 0600 local API key store (`keys.local.json`), bounded 512-entry in-memory preview article cache & unified `resolve_article`/`resolve_article_or_cache` resolver, live LLM delta（`read_stream_from`）& queue status stream hub (`LlmStreamSink` / `streams` / `stream_statuses`), translation abort registry, and background task progress registry.
src/rss_unsubscribe.rs: 单条、批量和同步退订共用事务。保留用户收藏、批注或讨论过的原文。
src/rss_fts.rs: 打开写库时用事务升级文档号。按文档号维护文章和划线的 trigram 索引。更新非检索字段时跳过分词。
src/knowledge_search_tests.rs: 验证标点与英文大小写。为记忆闪电提供合成节目。验证正文、译文、字幕、作者和旧标题召回。校验跨连接失效。用两万条合成内容测量检索耗时。
src/rss_scale_tests.rs: 交替对比 13 篇简报已读查询。验证中英混排、检索字面量、写入列、跨页同步、旧索引升级、替换、软删除和稀疏筛选。一万篇合成文章的计时测试需手动运行。
src/rss_briefing.rs: 分页前去掉预览和已退订来源。排除旧收藏事件。按统一发布时间在两种时间索引范围取候选。反馈缺来源时按文章补齐 ID。按 ID 批量提取导读原料。原版未变时才提交补译。按简报 ID 一次查写 read_state。校验缓存后原子提交换篇与偏好。
src/rss_bookmarks.rs: 收藏变更后刷新推荐画像。在同一事务保存预览原文与收藏。为预览回填标记。只统计存在原文的收藏。
src/rss_db.rs: 用独立时间戳记录划线改色。保存原线型和批注。单篇旧订阅从正文补视频，不改历史记录。全文仅按编号和链接补齐订阅媒体。为有效划线建立网址索引。按文章编号取回来源和标题。同毫秒反馈按行号倒排。迁移合并公众号重复文章和用户记录。摘要刷新保留全文。旧设置默认开启音频随听字幕。按收藏时间和行号续页。正式订阅接管同编号预览。将简报批处理交给 rss_briefing。文章与划线保留英文大小写折叠并转义通配符。内容重复时只写抓取时间。最新列表按时间索引和末行 ID 续查。按文章 ID 批量已读。退订交给 rss_unsubscribe。订阅流隐藏已退订的源。配置 SQLite `cache_size`/`mmap_size`/`temp_store=MEMORY` 与 `open_readonly` 只读工厂，启动幂等迁移旧 `rss.t5t6.com` 微信公众号订阅至 BestBlogs 源并清空旧错误，委托 rss_fts 升级全文索引。单源按 ID 聚合、有效划线先筛选后分页、`list_articles_paged` 偏移分页及 `FTS5 + 零分配 INSTR/LIKE 正文与作者短词/混合词融合召回`、批量高亮聚合查询、`upsert_articles` 微博/X Article 已水合长文防降级保护，并持久化 `english_font_family` / `english_font_size_offset`、分组顺序、订阅桶手动排序（`subscription_order`）、侧栏排序与展开记忆（`sidebar_sort_mode`/`sidebar_expanded_folders`）、各频道倍速和精读语速、外文默认双语模式/排印顺序/样式配置，以及 `hn_origin`/`hn_source_mode` 与 `hn_discussions` 讨论缓存表，并聚合 `PersonalFeed` 入库时间与内容活跃度及支持事务级批量退订/恢复/标已读。 Local SQLite persistence for personal RSS feeds, cached Qiaomu/personal/Obsidian articles, unified article_meta (labels/docNote/triage), read/bookmark markers, W3C-extended highlights, local `behavior_events` signals, persisted article AI chat histories (`article_chat:{id}`), article XHS card caches, and SipSettings.
src/obsidian_db.rs: 重扫保留网页划线的译文与定位。缺少译文的旧文件不清空译文。同一文稿重复剪藏保留本地修改和已有关联。保存本地文件夹、划线和笔记。重命名只更新数据库。取消订阅保留笔记。
src/obsidian_source/: [划线管理块](src/obsidian_source/AGENTS.md) 写入可读原句、批注和译文。新库根据断行位置和重复句序号重建定位。
src/obsidian_source.rs: 进程内串行写回划线与剪藏媒体。重存剪藏仅补缺失的媒体字段。读取剪藏的封面和视频。摘要去除图片标记。读取 Obsidian 目录建议，提供 macOS (`osascript`) 与 Windows (`rfd` 独立 STA 线程 `IFileOpenDialog`) 原生文件夹选择器及跨平台路径归一化（去除 Windows `\\?\` 逐字前缀）。确认后索引 Markdown 与划线。监听文件变化，按偏好写回。
src/query_dsl.rs: 仅在时长筛选中估算阅读时间。解析文章搜索、划线筛选和导出条件。
src/article_vision.rs: 从主帖、引用帖、正文和剪藏附件提取图片。按序号限量转为 JPEG。测试覆盖图片传输与拒图回退。
src/article_media.rs: 仅从缺少媒体的订阅详情补齐原视频。按正文位置与媒体类型选择可用视频。相对路径从来源展开。按宽度或密度选择清晰图，保留小图标。
src/article_media_tests.rs: 用合成订阅和正文核验直链视频、封面、清晰图与重复剪藏。
src/readability.rs: scoped_markdown 只清理已选正文。裸 pre 也保留代码格式。纯视频页保留标题与播放入口。正文精简前提取清晰图和视频。预览与剪藏保留封面和视频。动态正文支持 WKWebView 和 WebView2。剪藏 Markdown 头部可写入封面和视频路径。统一三层网页正文提取引擎（Layer 0 微信/GitHub/Substack/arXiv 站点特化提取器 → Layer 1 纯 Rust HTML5 DOM `dom_smoothie` 评分与懒图/相对链接归一化 → Layer 2 macOS 离屏 `WKWebView` 注入离线打包 `Defuddle` 兜底），供 RSS/HN 原文正文、社交链接剪藏与 X 书签外链归档共用。
src/web_clipper_images.rs: 仅测试回放时关闭附件下载。单图链接优先存原图，失败改存缩图。按地址复用结果。断网重建索引验证本地路径。
src/clip_replay.rs: 用独立书库逐篇回读剪藏结果。禁止空正文发起请求。
src/web_clipper.rs: 整页剪藏可补全订阅正文。测试串行验证同文合并与回执出队。prepare_clip_html 区分既有 Markdown、已选 HTML 与整页 HTML。普通网页视频保留直链与封面。扩展既可传原始 HTML，也可传 videoUrl 与 cover。普通剪藏与主动打开分流。继续阅读和指定练习只保留最后一次点击。重复保存不追加同一批注。提取 X 帖子和封面。视频写入剪藏附件，单个上限 80 MiB。本地优先网页剪藏器（`/clip/url-to-folder`、`/clip/folder/{get,set}`），抓取外部链接为 Obsidian Web Clipper 格式图文 Markdown（含 YAML frontmatter 与本地化下载图片至 `assets/<slug>/`），自动挂载为本地文件夹源并即时索引。
assets/sip-defuddle.js.gz: Gzip 预压缩的离线 Obsidian Web Clipper `Defuddle` 浏览器引擎（由 `book-engine/build-defuddle.mjs` 生成）。
src/weread_sync.rs: 查找本机 Python 和平台可执行文件。同步书架、进度和笔记。唯一书名匹配到本地书。按章节获取热门划线。
src/web_archive.rs: Pure-Rust Monolith-inspired single-file offline HTML archiver with bounded Base64 image inlining served via `/archive/{id}`.
src/media_titles.rs: 频道退订后从快照读取标题供收藏检索。关联检索与全局搜索共用译名查询。只缓存标题、译名和定位字段。库变更后重建。超出 12 MiB 不保留。
src/knowledge_search.rs: 借用原始字幕字节筛选原文命中。合并跨库候选。正文和字幕保留命中句，跳过时间戳。单独导入的节目按作者区分。
src/ambient_brain.rs: 为浏览器按选文匹配本地条目。为简报和检索共用纯文本清理。关联候选先按进度和时间选取，再读取译名与导读。复用全局检索入口和分词。Local privacy-first bilingual CJK/EN cross-modal hybrid search across highlights, full-history articles, books, Obsidian notes, and ALL SubCast media episodes (including `tr_cache`/`title-zh` Chinese translated titles and transcript/guide/deep-read bodies, with exact + multi-token + bigram IDF cosine + RRF fusion) and Ambient Connections recommender while reading.
assets/assets-manifest.json: 核心打包资产（词典、电子书引擎、离线脚本）的 SHA-256 与字节大小校验清单，构建期校验并内嵌进 `diagnostics.rs`。
src/capabilities.rs: 单一能力注册表（统一维护 9 项读写能力元数据、权限级别、输入 Schema 与调度执行），同时服务 `mcp_server`、`router` 与前端自检。
src/diagnostics.rs: MCP 报告区分鉴权、读取和 JSON 解析失败。结构化错误码枚举（`SipErrorCode`）与零泄露本地健康自检引擎（`/diagnostics/run`，核验数据库、内嵌资产清单、MCP、同步、AI 引擎与动态代理并输出脱敏 Markdown 报告）。
src/browser_api/: 本机模型清单与语音任务由 voice.rs 提供。[协议 4](src/browser_api/AGENTS.md) 提供网页翻译、生词与书库操作。按编号打开剪藏或原句练习。
src/mcp_http_tests.rs: 校验 scopedClipV1 握手。隔离验证协议复用和扩展请求。覆盖换译权限、首译、过期回执与重复提交。核对练习能力与无效编号。
src/mcp_http.rs: 剪藏正文转换交给 web_clipper。本机语音只允许写令牌。解析请求并转发浏览器操作。划线换译只允许写令牌。只汇总外部 POST 次数。计数不写磁盘。自检通过本机端口完成握手和分块工具查询。为 MCP、剪藏和书签解码长连接与分块请求。逐次校验权限。正文上限 8 MiB。按发送与接收顺序关闭套接字。
src/mcp_server.rs: 日用版优先监听 41937。NSH 测试宿主与独立测试环境使用动态端口。向浏览器提供本机连接。提供本次启动的外部请求摘要。只在本机监听。交给 mcp_http 读取请求。保留本机令牌、工具声明和 JSON-RPC 分派。Embedded local MCP 2025-03-26 JSON-RPC 2.0 Streamable HTTP server (`127.0.0.1:41937/mcp`) backed by `capabilities.rs`, persistent read/write Bearer token separation (`mcp-tokens.json`), and `/api/x-bookmarks/*` Clipper gateway.
src/rss_xml.rs: 复用 subcast-core 的尾部网页识别。按解压后字节设限。读满 50 篇后校验直接子项和 XML，再提前结束网络读取。仅在 XML 报错后修复裸 &、排版实体、控制字符和尾部脚本。保留 CDATA 与合法引用。不展开自定义实体。
src/rss_api.rs: RSS 和 Atom 在截取摘要前解码 HTML 实体。专用视频优先于附件和正文直链。视频封面与音频独立保存。RSS 与 Atom 统一公众号链接。预览、订阅、刷新和简报通过 read_feed_response 共用 10 MiB 上限。刷新失败保留原文并记录错误。XML 首次解析失败才向 rss_xml 请求重试。RSS 预览按原文编号回填站内收藏。正文补全保留原有媒体。路由决定是否写入已读。Qiaomu RSS public API client (https://rss.qiaomu.ai), priority-ordered full-text RSS 2.0/Atom 1.0 XML parser (content before summary + multi-node CDATA/XHTML), non-mutating RSS feed preview, and OPML 2.0 import/export.
src/discovery.rs: 筛选后按偏移返回当前页和匹配总数。博客只复制当前页。Offline/online discovery catalog unifying Qiaomu featured feeds (with `lookup_qiaomu_source_description` over 201 curated intros), BestBlogs-backed WeChat RSS (375 accounts with curated intros and `lookup_bestblogs_wechat_for_legacy_t5t6` migration resolver), 2,010 independent blogs/newsletters/engineering blogs (Chinese + Global) with descriptions, and 184 SubCast video/podcast picks.
src/english_study.rs: 英语学习后端引擎（`/study/scan-words` 100% 离线 SQLite 词典 8 级考试标签+词频+FSRS 生词本回显扫描、`/study/known-words/*` 已认识词表维护、`/study/analyze-sentence` 长难句主干/意群/从句/阅读难点结构化剖析、`/study/word-tips` 去幻觉 AI 词根/辨析/CEFR 记忆技巧）。
src/knowledge.rs: 按网址核实后返回本页最新 80 条划线。按原句、前后文和来源关联网页划线。汇总文章、书籍和媒体划线。内嵌预编译 SQLite 只读词典索引 `assets/dict/en.sqlite.gz`（零 JSON 启动解析、mmap 亚毫秒查词）。生词与原句出处一起保存。
src/card_ai.rs: 小红书知识卡片统一 AI 提炼引擎（`cardsProvider`/`cardsModel` 场景路由、固定系统提示词复用 Claude 温进程、本机 CLI Agent 180s 协作式超时取消、容错流式 JSON 解析与历史机械切片缓存自动识别自愈）。
src/cards.rs: 允许从音色面板打开 macOS 朗读设置。复用系统下载目录。清理保留文件名。防止覆盖同名导出。将文章、社交动态、预览剪藏、电子书和播客分页绘制为小红书 3:4 知识卡片（委托 `card_ai` 执行 AI 提炼并杜绝机械回退切片污染持久化缓存，支持结构化社交引用/外链/多图提取与防盗链 Referer 下载）。复用 card_art 字体与绘图函数。
src/models_catalog.rs: Remote LLM catalog fetcher (`/settings/fetch-models`) querying Google Gemini native `/v1beta/models` (with `models/` normalization, pagination, filtering & Gemini 4 newest-first ranking), OpenRouter, OpenAI-compatible gateways, Anthropic, and Ollama `/api/tags`.
src/recommend_pool.rs: External discovery candidate pool (unsubscribed Featured/WeChat/2,010 Independent Blogs & Newsletters, 184 SubCast Video/Podcast picks, and embedded Hacker Books rankings) backing infinite "换一批" rotation.
src/briefing_translation.rs: 核对期次、分组和选文。先读本机译文和文章。按原文去重，分批补译，按原版校验结果回填。
src/briefing_catalog.rs: 为 48 个公开 HTTPS 来源标注中英主题。每日轮换三席。跳过已降权来源。
src/briefing_pool.rs: 复用 RSS 容量上限。每个来源按日期取近两周内的四篇。缓存保留往期原文入口。手动联网测试核验目录。
src/briefing_feedback.rs: 分开计算主标题和摘要权重。过滤共用栏目名和页脚的干扰。区分批量已读、主动停留和当前收藏。按文章核对推荐理由。来源降权保留 72 小时。
src/daily_briefing.rs: 往期按当前已读记录统计略过来源。每期每个来源至多计一次。在本机选择来源和候选。仅发送候选信息供模型编排。保留本机理由。精读、速览和热点去重同主题。当期回读只投影隐藏已拒绝内容。换篇沿用同一套反馈。首屏只读本机译文。模型不可用时保留当前选文。维护去重刊头与当期进度。换篇继承本期新译文。过期换篇保留原文。合并离线与生成结果后再补译标题。「今日细品」每日 3 篇必精读 + 10 条事件聚类速览引擎（`/recommend/daily-briefing`、`/recommend/briefing/mark-read`），结合本机阅读画像、短讯/版本日志前置过滤、多源事件合并与按日 SQLite KV 缓存，支持 AI 编排与离线引擎优雅降级。
src/reading_cache.rs: 按账号和书籍隔离资料、目录与热门划线。汇总并清理原生缓存。
src/transcript_history.rs: 保存字幕来源选择、时间映射和手动偏移。 字幕覆盖前保存每集上一版。事务交换字幕、译文、导读与精读。随单集删除快照。
src/transcription.rs: 浏览器按本轮编号停止和查询。约束单集任务并发。按阶段上报进度与剩余时间。转发停止和分段暂停。
src/episode_query.rs: 未播完单集同时用于推荐和节目列表。分页前筛选音视频收藏。按保存时间和编号续查。统计有效单集。批量回填预览收藏。按末集 ID 续查。按频道、分组、平台、标题和播放状态筛选后再分页。频道别名不覆盖单集标题。
src/media.rs: 文章伴读将图片留在本轮请求。模型拒图时提示仅用文字。浏览器本机任务关闭共享字幕和自动精校。保存设置后释放旧推荐画像。Windows 后台扫描只查工具路径。读取详情和预览时核对单集收藏。写操作交给 ops。保留 CLI 列表入口。返回字幕版本和离线路径，并在单集迁移后经 `resolve_episode_id` 自动跟随规范 ID 防止孤儿写入。补译时只合并同版目标行。 单集详情返回上一版标识。同一单集共用转写任务。重新识别跳过共享字幕。按发布时间混排节目。分开本地模型与云端配置。精读长文按 articleProvider 路由并归一化 Gemini 设置，支持本地 Agent 模型拉取、真实对话级连通性测试（`test_llm_provider`）、`resolve_scenario_provider` 未就绪服务商自动降级默认引擎、`translate_titles` 支持 `titleTranslateMode`/`titleProvider` 可配置 AI 批量标题翻译与谷歌回退、池状态/重置与任务取消；`ask_article` 自动注入 `hn_discussions` 社区讨论与精选评论上下文；`resolve_video_stream` 支持 `native-hls`/`proxy-hls`/`mp4` 分级解析。 SubCast bridge for live YouTube/Apple Podcasts search, show preview (keep_preview), two-way community shared transcripts/translations/deep-read articles/guides, progressive batch subtitle translation & single-line retranslate, cached bilingual list titles, multi-engine ASR (with qwen3-asr default + CrispASR prewarm), AI deep-read/guide/Q&A, local CLI agents, TTS preview, and unified settings (merging user-added custom provider models + crispasrInstalled). 未订阅 YouTube 频道预览在 RSS 不可用时回退到 `youtube::preview_channel_fallback`。
src/book_db.rs: 按书籍编号保存术语表、笔迹和文本框。清空封面时更新同步时间。恢复缺失文件时保留书籍 ID、进度和批注。自定义目录支持本地 file URL 和用户目录缩写。新增 `english_font_family` / `english_font_size_offset`、WebDAV 同步字段、同步墓碑表、释放本地缓存与 `legado_*` 网络书源元数据/章节/Cookie/净化规则表。Local SQLite persistence (`sip-books.db`) for Bookshelf items (including rich metadata & attached audio paths), reading progress/timer, named bookmarks, per-book AI chat sessions & drafts, 20 custom quick prompts, appearance/watch-folder preferences KV, and 6 bundled public-domain starter EPUB seeding with deletion guard.
src/webdav_client.rs: 统一同步传输层（SyncTransport），封装纯 Rust RFC 4918 WebDAV 客户端（含并发限流与坚果云 429 退避）、零配置本机云盘文件夹驱动（LocalSyncClient 原子写入）与 macOS / Windows 跨平台云盘目录自动探测（iCloud/坚果云本地盘/OneDrive/Dropbox/Google Drive）。
src/app_sync.rs: 按划线改色时间合并颜色。同步音频随听字幕开关。同步退订以本机源 ID 记录远端删除时间。全站多端数据同步引擎（`_sip/sync/*.json`），基于 `SyncTransport` 实现订阅源与分组、播客/视频节目（`subcast-core`）、文章已读/收藏/元数据、跨模态金句划线、生词本 FSRS + 已认识词、AI 阅读记忆（`MEMORY.md`）与白名单安全设置（`settings.json`）的语义级无冲突合并、墓碑防复活与每域 ETag 快路径。
src/book_webdav.rs: 独立合并书内划线颜色和批注。全站与书籍云同步统一编排引擎（同时支持本机云盘文件夹与 WebDAV 且数据格式 100% 互通），按 `AppSyncScopes` 调度书籍原件/进度/书签/划线/伴读与 `app_sync` 六大域同步，并以 `index.json` 的 `app_revision` 保持闲置态 1 次 `HEAD` 请求零传输快路径；状态查询默认关闭本机云盘目录探测（仅在用户打开云同步设置页时按需探测），避免启动阶段触发 macOS TCC 权限弹窗。
src/recommendation_tests.rs: 检查短暂打开不改变权重。用隔离数据库对照订阅与跨媒体推荐。验证主题偏好、连载期号、短摘要转载和本地选文比例。
src/test_state.rs: 合成配置不读取日常钥匙串。隔离标题快照。在独立目录初始化运行时、书籍库、订阅库和媒体库。仅供测试。
src/media_request_tests.rs: 对跨月交谈和主动消息提供可控回执。捕获九位助理实际发出的请求。核对角色、上下文与推荐边界。本机模型记录播客请求。核对模型覆盖、个人偏好和长文片段还原。
src/webdav_tests.rs: 共用进程同步锁的测试按顺序执行。本机 Mock WebDAV 与本地云盘双端集成测试，覆盖书籍无冲突合并、按需下载、网盘新书发现、墓碑删除、1 请求 ETag 快路径以及全站六大域双端同步合并与冲突保留。
src/book_meta.rs: 查找作者和封面。按目录及子文件夹递归检查新书（跳过隐藏目录与包目录），以文件指纹和内容去重。
src/book_extract.rs: 解析 EPUB、CBZ 的元数据并导出封面入口。
src/book_covers.rs: 过滤空白图。用 PDFKit 绘制封面。分批修复书架中的旧图。
src/book_extract_tests.rs: 验证封面提取、空白判断、旧图修复与删除范围。
src/book_read_along.rs: Local audiobook attachment (`mp3`/`m4b`/`m4a`/`wav`/`ogg`/`flac`) and companion `.srt`/`.vtt`/`.lrc` timestamp cue parser backing Read-Along sync.
src/kindle_sync.rs: 与配对共用挂载卷列表。Bidirectional Kindle/KOReader synchronization engine parsing KOReader `.sdr/metadata.*.lua` and bilingual Kindle `My Clippings.txt` via SSH, USB, or local file with highlight deduplication and KOReader progress pushback.
assets/sip-joka.js.gz: Gzip 预压缩的内嵌 Joka 渲染器和授权声明。由 book-engine/build-joka.mjs 生成。
assets/book-engine/book-engine.css: 与 book-engine/src 同步。按 PDF.js 的字宽和旋转角定位选区。PDF 按滚动条内剩余空间居中。
assets/book-engine/book-engine.js: 离线阅读脚本以标准 SIMD 解码 JPEG 2000。内置 JPEG 2000、JBIG2 和 CCITT 的备用解码器。PDF.js TextLayer 保留换行。鼠标事件区分双击与拖选。正文到达后才执行分页。TXT、Markdown、HTML 用受限 HTML 章节。分页渲染前复位旧页滚动条。
assets/book-engine/book-engine.js.gz: 供书籍服务器传输。解压后必须与脚本逐字节一致。
src/book_server.rs: 小红书两类图床共用来源标头。/legado-manifest 与 /legado-chapter 提供在线书源清单与按需章节流（/book 对 legado 返回 409），自定义代理仅接收启用书源的原站请求。/ocr 返回本机书页文字。/fonts/catalog/ 校验令牌，只读预览缓存。/joka/ 为海报提供本机页面、预压缩脚本和共享标志。/fonts/ 与 /fonts/system/ 提供默认文楷、按需缓存内置字体及本机白名单字体直出。/hackerbooks/{id} 按需拉取并永久缓存封面缩略图。/yt-embed 提供含 `strict-origin-when-cross-origin` 与 `YT.Player` 双向桥接的 YouTube 内嵌播放器宿主页。Zero-CORS Tokio HTTP/1.1 loopback asset server (`127.0.0.1:0` + random session token) serving gzip-precompressed Foliate/PDF.js/TextBook engine, fonts, cover images, HTTP Range-streamed book & audiobook files, allowlisted `/img-proxy` and Safari-header/HLS `.m3u8` URI-rewriting/streaming `Range`/`206` `/media-proxy/*` (weibo/x/wechat/bluesky/jike/xiaohongshu/bilibili/threads/pixiv/zhihu/reddit/github/v2ex), and root-allowlisted `/vault-asset` 提供本地图片和视频。视频支持 HEAD 与 Range 分段读取。
src/book_source/: 对每次请求固定已核实的公网地址。仅向同源请求发送登录凭据。Legado 3.0（XIU2/Yuedu 兼容）本地自治书源解析引擎（规则引擎、`boa_engine` JS 沙箱、SSRF 防护/限流/GB18030、净化与 EPUB 3 固化、`/books/sources/*` RPC）。不预置第三方小说站规则。
src/book_ai.rs: 支持多书问答、选区附图、批注候选与笔记导出。返回实际提供译文的引擎。offlineOnly 查词只读本地词典，未收录时直接返回空释义。translateOnly 区分短选文翻译与查词；Google 翻译采用「动态代理直连重试 → SubCast/Relay 双轨兜底 → 内嵌离线词典兜底」三级容灾，AI 划词翻译遵循 `bilingualProvider` 场景路由。Book AI Companion streaming Q&A, local smart note-title extraction, Google Translate + AI context-aware lookup/translation, AnkiConnect (`127.0.0.1:8765`) live sync, and Obsidian-compatible `type: reading-note` Markdown exporter.
src/book_import.rs: macOS 缺少封面时读取 PDF 首页。将 DOCX、ODT、RTF 的正文转换为 HTML 副本。统一路径和字节入库。临时文件强制复制。按内容恢复遗失的副本。
src/book_import_tests.rs: 比对离线脚本、压缩副本与样式摘要。WebView2 回读五种文本正文。验证居中、边缘及滚动范围。隔离验证跨平台地址、格式、回读、重导与书签。
src/book_discovery.rs: 通过 book_import 保存下载。Three-source book discovery client for personal Hacker Books lists, Project Gutenberg OPDS search & EPUB import, and Qiaomu Ebook Library (`ebook-mcp.qiaomu.ai`) with 0600 refresh token & SHA-256 verification.
src/book_tools.rs: 拒绝保存纯白封面。将本地书籍导入交给 book_import。按固件标记识别 Kindle。朗读使用当前系统音色，兼容旧 macos 引擎名。Local book/cover importers, native read-only `rusqlite` Calibre `metadata.db` searcher/importer, wireless Kindle delivery (KOReader & Native with USB pairing & offline EPUB→AZW3 conversion), and macOS native `say` + unified TTS synthesis.
src/reading_profile.rs: 仅打开不表示喜欢。合并阅读记忆、当前收藏、划线和近期操作。匹配主题时保留可核对的推荐理由。
src/recommend_terms.rs: 共享主标题提取、中英分词、跨语言概念与余弦相似度。区分原词匹配与概念扩展。
src/reading_preferences.rs: 忽略多行注释。子级标题继承所属偏好。按内容种类与编号保留最后一次明确偏好。来源降权单独计时。按记忆段落分离关注与回避。统一发布时间单位。
src/recommend_reason.rs: 为推荐卡提供原因编号和原始书名。保留旧版文字。
src/recommend_batch.rs: 按来源分批。按标题、导语、期号和链接识别转载。限时入口允许助理复核同名文章的新原句。
src/recommender.rs: 从未读订阅、未播完单集和书架生成跨媒体推荐。按入口传入同名候选的核对方式。按可用本地内容分配发现位置。反馈落库后刷新订阅流画像。
src/stream_ranker.rs: 使用本机阅读画像。综合 BM25、余弦相似度、来源分散和曝光衰减。翻页沿用会话快照。
src/stream_ranker_tests.rs: 隔离验证订阅排序中的曝光、来源、多语主题与共识。

src/weread_policy.rs: 按书记录暂停或隐藏。恢复时保留旧笔记。
src/walk_translation.rs: 按本书术语表翻译段落。向简报共享缓存键。漫步、标题、文章和 HN 评论共用翻译缓存。按 bilingualProvider 与 bilingualModel 选择模型。按句切分超长段落，缺片时保留空位。免费引擎补译失败项。
src/card_art.rs: 为视频字幕核实字族与行宽。共用字体、颜色、文字度量、绘图与 PNG 编码。
src/quote_poster.rs: 桌面文件层保存 PNG 和 HTML。同名文件依次编号。为无浏览器测试提供原生图片渲染。独立保存接口按用户选择写入图片。

src/cohere.rs: 语音输入通过临时 WAV 调用本机子进程。结果不写入字幕库。复用音频缓存。按语音段暂停和继续。支持 Apple 芯片 Mac 与 Windows x64 按需下载并 SHA-256 校验运行库（Windows 拉取官方 cpu-vulkan 归档并在失败时回退 CPU）及权重。获取音频，启动识别（并行失败自动退回单进程）并写入字幕。

src/cohere_worker.rs: 直接从本地引擎目录加载签名的 transcribe.cpp 动态库（macOS arm64 / Windows x64，零临时写盘；Windows 通过 `SetDllDirectoryW` 注册 DLL 目录并按 UTF-8 传路径）。切分语音（高密度语种自动收紧至 16–22s），遇到分段超长/截断/重复（17/18/19）按静音谷递归二分恢复并跳过过短片段（21），把词时间换算到整期时间轴。

assets/transcribe-macos-arm64/: 保存 Apple 芯片引擎声明（NOTICES.txt），动态库按需下载缓存至用户数据目录。

src/study.rs: 复用 SubCast 的字幕轨、章节、自动校准、离线下载和片段识别。按版本写入单句校订，按播放时间提取原声。
src/pinterest_boards.js: 在临时网页中识别本人主页与已保存画板。滚动收集卡片，跳过带锁项。
src/pinterest.rs: 原生 Pinterest 资源接口引擎（BaseSearchResource 图片/作者/画板搜索、UserFollowingResource/BoardsResource 关注与画板导入，含 WKWebView 回退），规范化公开主页、画板和 RSS 地址。为灯箱提供大图。
src/social.rs: Substack 等社交源先解码正文再截取摘要。Pinterest 预览、订阅和刷新共用社交 RSS。已配置 EveryInfra 时允许用它检索小红书。退出和更换账号废弃旧凭据回执。Reddit 状态查询不回写来源未知的 Cookie。Reddit 自动读取等登录页面结束。手动读取仍检查有效会话。社交登录和通用重置不改变公众号直连冷却。预览和订阅共用文章编号，仅隔离来源。社交预览和单篇直读回填本机收藏。全平台连接器注册表（X / 微博 / Bluesky / 即刻 / 知乎 / Reddit / GitHub / Hacker News / Mastodon / Substack / V2EX / 小红书 / Threads / B 站 / RSSHub），含微博/知乎/小红书原生引擎委托、Reddit 原生 WebKit Cookie 登录态 JSON API + 离屏 WKWebView 同源兜底 + 自建 RSSHub 四轨解析、小红书 30 分钟全量刷新冷却、即刻 `api.ruguoapp.com` Token 直连与自动刷新、即刻全站搜即友与圈子、`/topic/:id` 圈子订阅、关注列表导入（`/social/jike-following`）及 `/1.0/mediaMeta/interactive` 视频地址解析（`/social/jike-video`）与转发媒体提取、`zhihu:column:` 专栏解析、GitHub/V2EX/Substack 免登录原生解析、`SocialPostMeta.hn` 扩展字段、HN 委托 `hn`/`hn_discussion` 双轨引擎与单篇剪藏、`/social/clip-url` 单篇正文抓取、统一社交/文章 AI 上下文格式化（`format_article_content_with_social` / `build_article_ai_material`）、委托 `social_discover` 提供全平台精选与 GitHub/Reddit/B 站实时账号搜、及 `social_filter` 安全过滤、搬运/粉丝标注、跨平台本尊混排与可扩展 `limit` 深搜支持。
src/social_discover.rs: 全平台探索发现与统一内容检索模块，维护 14 个平台 100+ 高质量热门精选账号（`curated_social_picks`）、5 套跨平台「主题一键订阅包」（`/social/starter-packs`）、GitHub/Reddit/B 站免登录或登录态实时账号检索，以及统一平台帖子/视频/仓库内容检索端点（`/social/search-content`：HN Algolia、Reddit、Bluesky、GitHub、B 站、YouTube、公众号）。
src/weibo.rs: 微博原生引擎，支持 Cookie 登录态真实校验（`fetch_weibo_current_user`）、桌面/移动与 `$render_data` 四级兜底长文水合及单篇按需展开（`weibo_obj_needs_longtext` / `hydrate_weibo_article`）、微博超话时间线（`fetch_weibo_supertopic`）、桌面全站搜博主与超话（`/ajax/side/search`，识别认证状态并支持可配置抓取条数）、关注与超话分页批量导入（`list_weibo_following`）、单条微博结构化剪藏（`clip_weibo_single_post`）及过期视频地址按需刷新（`resolve_weibo_video_for_post`）。
src/wechat_mp.rs: 直连请求按完整响应串行。频控时停止当前直连和备用请求，冷却只自然到期。登录态检测仅确认后台会话。既有精选源和已配置数据服务保留。
src/wechat_mp_tests.rs: 本机回环验证并发直连阻断、原有备用流程、登录检测和错误脱敏。
src/xiaohongshu.rs: 小红书原生 WKWebView 引擎，提供 2.5s 串行请求门禁、15 分钟验证码熔断器、6 小时 `xsec_token` 缓存、登录态博主搜索（`search_xiaohongshu_live`）、主页笔记存根流（`fetch_xiaohongshu_user`，未登录保留 RSSHub 兜底）、单篇笔记按需水合（`hydrate_xiaohongshu_article`）与剪藏解析。
src/zhihu/: 知乎原生与 WKWebView 双轨引擎目录模块（3 个子文件：`mod.rs`、`feeds.rs`、`social.rs`，详见 `src/zhihu/GEMINI.md`）。
src/social_filter.rs: 非 AI 确定性社交安全过滤与跨平台排序引擎（Unicode 数学花体/全角/繁简归一、Bluesky ATProto `labels` 识别、X 原生 `possibly_sensitive`/媒体警告识别、NSFW 账号/帖子分层规则打分、X 随机数字垃圾小号过滤，以及粉丝量解析、搬运/后援会降权与跨平台 Top-1 保底混排）。
src/hn.rs: Hacker News 双轨引擎核心模型、主题元数据、升温榜/产品雷达/最佳评论启发式算法，以及云端快照（`hn.qiaomu.ai`）+ 本机 Algolia/Firebase 兜底榜单拉取。
src/hn_discussion.rs: Hacker News 讨论与前 24 条评论双轨拉取、SQLite `hn_discussions` 持久化缓存、本机 AI 中文讨论速读生成、批量评论中文翻译、单帖剪藏及 AI 伴读上下文格式化。
src/x_client.rs: X Cookie 直连 GraphQL 引擎（UserByScreenName、UserTweets、Bookmarks、DeleteBookmark、TweetResultByRestId）、统一 X Article 长文 DraftJS 富文本/内嵌配图提取与 `/rss/article` 按需水合（`extract_x_article`、`needs_x_article_hydration`、`hydrate_x_article`）及单帖结构化剪藏（FxTwitter → 官方 Syndication → GraphQL 三级提取 MP4 视频流/多图/引用/外链卡片），适配 2026 `/core/` 用户资料与 `/avatar/image_url` 头像路径、`video_info/variants` MP4 视频流提取、`t.co` 外链与 Link Card 展开，内置动态 queryId 自愈、四道防风控护栏（缺失头像或过期代理缓存自动跳过冷却）及 `social_filter` 敏感推文/账号元数据过滤。
src/wk_cookies.rs: 核对 Pinterest 域、标记和有效期。仅按域清除会话。为独立登录窗分配会话编号。只关闭相同会话。缺少原生登录窗时不引用 macOS 接口。仅 macOS 暴露废纸篓桥。封装跨平台原生 WebView 会话（macOS WKWebView + Windows WebView2 `CookieManager` 读取清理、代理参数注入 `format_chromium_proxy_arg`、离屏 `fetch_page_via_wkwebview` 提取、`supports_native_cookie_capture` 能力标记、公众号 URL token 解析与原生登录窗口 `native_login_last_error`/`native_login_current_url`），自动提取 X / 微博 / 即刻 / 知乎 / 小红书 / Reddit / 微信公众号后台 / YouTube / B 站 / TED 登录态。
src/windows_cookies.rs: 关闭窗口取消队列中的打开请求。清理失败显露给调用方。初始化失败时清空等待队列并逐项答复。向 windows_reader 提供登录目录和代理参数。Windows 原生独立 WebView2 登录窗与 Cookie 桥接（专用 STA 线程、`ICoreWebView2EnvironmentOptions` 自动注入 Sip 生效代理、`ICoreWebView2CookieManager` 读取/清理 `HttpOnly` Cookie、原生允许 Google/Apple `NewWindowRequested` 子弹窗与中文加载失败诊断页）。
src/word_atlas.rs: 词光（Word Atlas）富媒体词典增强层，通过 `https://words.qiaomu.ai` 懒加载并持久化缓存轻量索引、批量缩略图元信息查询（`/vocab/atlas/batch`）、词条分块、512px WebP 插画、英美/例句 MP3 音频及交互音效（`/vocab/atlas/sfx`），结合本地 SQLite 词典做词形还原匹配。
src/macos_cookies.m: Pinterest 使用可前后导航的宽窗口。清理等待超时返回失败。读回执超时不保留字符串缓冲。macOS Objective-C WebKit 桥接，主队列安全读取/清理 `WKWebsiteDataStore.defaultDataStore` Cookie 与存储，提供按目标站点动态设置 `Referer` 的 `sip_wk_fetch_page_json` 离屏 SPA 页面提取，以及带完整 `WKUIDelegate` 子弹窗与 `WKNavigationDelegate` 加载失败中文诊断页支持的原生 OAuth 登录窗口（`sip_open_native_login_window`/`sip_close_native_login_window`/`sip_native_login_last_error`，支持 X 与 Reddit Google/Apple 登录弹窗）。
src/stats.rs: 收藏合计只含有原文的文章与仍在库的单集。聚合播客视频、电子书、微信读书、文章、动态、金句与生词数据。记录跨模态学习心跳并生成 AI 学习画像。

src/x_bookmarks.rs: X 书签 SQLite 持久化（元数据、墓碑防复活、待取消队列、多账号状态）、多格式 JSON 标准化解析、推文/X Article 富文本渲染与结构化 SocialPostMeta（含旧书签图片兜底补全）。

src/x_sync_sources.rs: 零外部 CLI 依赖的 X 书签同步引擎（Sip 原生 X GraphQL 书签拉取与取消收藏、官方 X API v2 OAuth 2.0 PKCE 本机回调、JSON 文件导入、外链正文抓取离线归档）。

## 讲解视频

- 新建任务时，`video_editor::brief` 与 `build_director_guidance` 共同指导分镜。配音时长决定镜头边界。
- macOS 新建讲解视频默认自由定制。日报选讲解画风时使用自由舞台。快制、预览与日报原有四种预设使用原生分镜。原生分镜用 `colorScript` 和单镜 `design` 定义构图与运镜。
- 自由舞台按口播时序生成离线 HTML。画面可跨句延续。换风格和精修走 WebKit 渲染路径。
- 两条路径共用成片验收。任务交付后移除 `.pending`，历史扫描才收录 `video.mp4`。

src/image_gen.rs: 原图方案直接绘制，跳过信息图改写。接收绘图提示，调用云端接口或独立 Codex 生图进程。问答进程保持只读。支持取消。由 desktop_files 将成图路径转换为 file URL。
src/mcp_omni.rs: 调研兼容旧 query，拒绝空来源。播客过滤视频频道。为 CLI 聚合多渠道检索与两阶段调研。
src/epub_digest.rs: 将章节和封面组装成含 NCX 目录的 EPUB 3 文件。
src/mcp_handlers.rs: 文章问答可读图，不自动绘图。匹配节目和书名时忽略空格与标点。与阅读器共用预览收藏和标记回填。按工具名称分派 MCP 请求。复用本机数据接口。
src/show_history.rs: 按平台分页读取节目历史并后台回填。
src/media_save.rs: 校验媒体地址。负责复制、下载、取消和任务终态。
src/media_transfer.rs: 传输文件和 HLS 流。失败时清理临时文件。同名文件分开提交。
src/media_export.rs: 显示完成前释放同集占用。返回字幕样本和缺译条数。按画质选源。串联下载、字幕与保存。自动画质的原片在后台缓存。
src/download_progress.rs: 计量字节、速度、字幕句数与阶段。由任务列表传给前端。
src/download_font.rs: 根据行序绘制单语或双语预览。校验内置字族。预览与 FFmpeg 烧录共用同一行宽、换行和透明背景。
src/download_pairs.rs: 清理字幕换行标记。匹配同段双语标点。仅在逐词校验通过时使用词头时间。未翻译的段落保留原文。
src/download_captions.rs: 预览与导出共用逐句校时。取当前句、邻句、长句、首尾和四分点。按下载行序输出可开关字幕或烧录字幕。
src/media_save_tests.rs: 验证文件地址解码、原图复制与无损下载。Windows 用合成短片回读双语轨和烧录画面。验证播放时间选句、缺译统计和字幕回读。覆盖错误页拒收、进度、取消与同名文件保护。
src/library_transfer.rs: 识别稍后读导出格式并导入书库。
src/briefing_audio_export.rs: 按栏目插入停顿。合并旁白并导出早报音频。

[PROTOCOL]: Update this header on change, then check AGENTS.md
