# 学习助理的会话、记忆与图片

## 新对话保留什么

新对话独立保存消息、输入草稿和绘图素材。助理共用读者自述和阅读偏好。输入草稿只在当前应用进程内保留。新对话直接说“把上面的做成一张图”时，如果缺少本轮选文和上条回答，助理保留草稿并提示补充材料。旧会话的命中不会成为绘图素材。

打开顶栏的历史对话可以看摘要，输入至少两个字符可查旧问答。点击命中后回到原问题。关闭“引用其他对话”后，仍可手动查找。关闭“联系以前学过的内容”会一并停用自动跨会话引用，并清除额外保存的历史摘录。当前对话仍会延续最近的消息。

## Cindy 的做法与 Sip 的选择

| 问题 | Cindy 公开实现 | Sip 当前实现 |
|---|---|---|
| 摘要属于谁 | [任务摘要](https://github.com/makecindy/cindy/blob/922011868225d88eb37e9cd334798c9195d4f75b/apps/desktop/src/main/sessionTaskSummaryCore.ts)给置顶卡生成简短状态，提交前核对任务是否仍有效。[记忆规则第 5 节](https://github.com/makecindy/cindy/blob/922011868225d88eb37e9cd334798c9195d4f75b/docs/product-rules/cindy-memory.md)禁止把压缩摘要永久写进个人记忆。 | 会话切走时在本机抽取最多三组问题与结论。旧目录每次最多补齐 32 个。长对话超出近期上下文后，单独补充较早的问答要点。摘要不改读者档案。 |
| 换个说法还能否找到 | [历史搜索](https://github.com/makecindy/cindy/blob/922011868225d88eb37e9cd334798c9195d4f75b/apps/desktop/src/main/localDb/chatHistorySearch.ts)先限定对话范围，将全文和可选向量检索的名次合并。长期记忆单独维护可编辑的索引。 | 通过历史目录限定可读文件。短语、主题词和多语概念参与排序。在 macOS 上加入可用的[系统句向量](https://developer.apple.com/documentation/naturallanguage/nlembedding)。检索和摘要不需要额外的云端模型。 |
| 回答为什么提到旧事 | [记忆回执](https://github.com/makecindy/cindy/blob/922011868225d88eb37e9cd334798c9195d4f75b/packages/maker-shared/src/memoryReads.ts)按范围和条目标识合并。读取与写入分开，单纯搜索不算读取。 | 展开回答下的“记忆来源”，查看实际提供给本轮的上下文。问答带消息编号，站内资料有链接时可以打开。回执不证明模型的某一句话必然由某份资料得出。旧消息无回执时不猜来源。 |
| 如何纠错 | [记忆规则第 4 节](https://github.com/makecindy/cindy/blob/922011868225d88eb37e9cd334798c9195d4f75b/docs/product-rules/cindy-memory.md)允许从回执就地查看、编辑和删除，写入前检查版本。 | 从“长期记忆”或“偏好与提醒”逐条纠正或移除。保存前比较原文，发现并发修改时保留草稿。旧回执只保留版本指纹。内容变更后显示当前版本并提示。移除偏好保留原聊天。 |
| 图片能做什么 | [Cindy 灯箱](https://github.com/makecindy/cindy/blob/922011868225d88eb37e9cd334798c9195d4f75b/apps/desktop/src/renderer/components/chat/ImageLightbox.tsx)按本地文件、远程地址和能否读取图片决定操作。[ChatGPT 图片](https://help.openai.com/en/articles/11084440-images-in-chatgpt)打开后可以直接下载。 | 图卡、灯箱、右键菜单共用复制与下载。复制图像与复制路径分开。本机图片可定位文件。灯箱按当前页取原图，切页重置缩放。 |

## 数据和检索边界

- 自动跨会话引用默认随学习回顾开启，并有独立开关。普通对话每轮最多向当前模型提供近一年内两段来自不同会话的相关问答。使用云模型时，选中的摘录会随请求发出。
- 历史目录用于初排。自动引用最多回查前 48 个会话，手动搜索扫描历史目录并展示前 24 个结果。两者都从每个会话仍可打开的最近 240 条消息抽取问答。工具回执、记忆写入、主动消息、图片代码和敏感内容过滤会减少可查条目。
- 句向量只重排前 16 个候选会话各自最近三组可用问答。没有系统模型时，使用短语、词项与概念。长尾同义表达和跨语言召回仍需用真实阅读场景持续评测。
- 普通对话的近期记录最多 16 条、总计 24,000 个字符。长期偏好另有 1,400 字符预算，超出时优先选择相关和最近的条目。用户现在的要求优先。
- 记忆与聊天分别保存。只删除一条偏好不会抹去原聊天中所有提及它的句子。要移除旧对话内容，请打开对应对话，核实后再清空。

## 复验入口

- `ext/sip-native/src/learning_assistant/recall_tests.rs` 核对提示内容、来源编号、跨语言正例、台风与复习的反例、开关和纠正。
- `tests/AssistantPreferences.test.tsx` 和 `tests/AssistantSessions.test.tsx` 验证版本冲突、来源回跳、图卡操作与窄窗。
- `ext/sip-native/src/media_save_tests.rs` 在隔离目录核对带空格、中文和特殊字符的原图字节与重名保护。
