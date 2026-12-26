# browser_api/
> L2 | Parent: ../../AGENTS.md

voice.rs: 只接受本机清单内的模型。短录音使用临时目录。回传 WAV 或带时间的文字。网页视频按轮次查询和停止。
mod.rs: quickPrompts 标记支持 /api/ext/quick-prompts 与 /api/ext/quick-prompts/save 读写互通。aiStream 标记支持 /api/ext/ai/ask/stream SSE 流式问答。新增 POST /api/ext/ai/warm 预热 CLI/ACP 进程池与 API TLS/密钥缓存。offlineSync 标记支持离线划线/生词/剪藏同步（sync/push 与 sync/pull）。scopedClipV1 标记支持已选正文。localVoice 表示支持本机识别与朗读。aiCatalog 暴露只读本机 CLI 与模型目录。vocabSpeak 提供 Sip 同款美/英单词发音。按方法和路径分发已授权的浏览器请求。自动发现和连接码共用协议版本与能力表。highlightTranslation 标示可更新划线译文。
language.rs: 为网页翻译、截图翻译和查词选择引擎。保留原句语境。区分实际来源、词典未收录与服务中断。
study.rs: 读写生词、熟悉度和复习进度。查询词光插图与发音。vocab_speak 按 Word Atlas → 本机英文 TTS（Samantha/Daniel）回退提供发音。
library.rs: 新增 quick_prompts_get 与 quick_prompts_save（共用 sanitize_quick_prompts 读写 subcast.quickPrompts，与桌面端快捷指令互通）。新增 ai_ask_stream（SSE 流式伴读，客户端断开自动 cancel）。新增 sync_push（幂等合并划线/生词/剪藏并处理删除墓碑）与 sync_pull（返回同步游标与统计）。旧转写入口区分导入与启动失败。ai_catalog 返回本机已探测 CLI Agent 与已配置服务元数据（零密钥泄漏）。提供伴读检索、问答、网页划线、剪藏打开、媒体导入和导出。批注和译文独立写入。旧译冲突返回 409，找不到网页划线返回 404。

[PROTOCOL]: Update this header on change, then check AGENTS.md
