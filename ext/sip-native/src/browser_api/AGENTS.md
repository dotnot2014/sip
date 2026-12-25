# browser_api/
> L2 | Parent: ../../AGENTS.md

voice.rs: 只接受本机清单内的模型。短录音使用临时目录。回传 WAV 或带时间的文字。网页视频按轮次查询和停止。
mod.rs: scopedClipV1 标记支持已选正文。localVoice 表示支持本机识别与朗读。按方法和路径分发已授权的浏览器请求。自动发现和连接码共用协议版本与能力表。highlightTranslation 标示可更新划线译文。highlightPractice 标示可按网页划线编号打开练习。
language.rs: 为网页翻译、截图翻译和查词选择引擎。保留原句语境。区分实际来源、词典未收录与服务中断。
study.rs: 读写生词、熟悉度和复习进度。查询词光插图与发音。
library.rs: 旧转写入口区分导入与启动失败。提供伴读检索、问答、网页划线、剪藏打开、媒体导入和导出。批注和译文独立写入。练习只接收已存网页划线编号。旧译冲突返回 409，找不到网页划线返回 404。

[PROTOCOL]: Update this header on change, then check AGENTS.md
