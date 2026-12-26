# PM-005: 学习助理混淆作品内容与读者经历、丢失学习轮次回执

- **严重级别**：P1（回答可信度与状态一致性）
- **涉及模块**：`ext/sip-native/src/learning_assistant/`（`chat.rs`、`guided.rs`、`continuity/`）

## 现象与根因

1. 学习助理在寒暄或回顾时，容易把书籍/播客里的观点误归给读者本人，或把读者未确认的计划当成已发生事实。
2. 同轮学习任务（`studyTurnId`）重试时，若缺少先行回执检查，会重复请求模型并可能产生互相矛盾的答案。

## 修复与围栏

- 严格区分作品原文与读者经历，按发言日和原文核对引用，寒暄不触发书库搜索。
- 在启动模型前先校验 `studyTurnId` 回执，复用已保存结果。
- 回归测试由 `ext/sip-native/src/learning_assistant/continuity/tests.rs` 与 `ext/sip-native/src/learning_assistant/study_turn_tests.rs` 长期守卫。

## 教训

- 任何涉及记忆回顾、引文归属或学习轮次的改动，都必须通过 `continuity` 与 `study_turn_tests` 回归测试。
