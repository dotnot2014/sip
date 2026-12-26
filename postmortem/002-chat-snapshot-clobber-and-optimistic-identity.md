# PM-002: 延迟快照覆盖流式对话与乐观气泡身份漂移

- **严重级别**：P0（数据一致性与核心体验）
- **借鉴来源**：Alma `postmortem/011`、`postmortem/364`（`ThreadStateLedger` / `SendKey` / `VanishGuard`）
- **涉及模块**：`src/utils/threadLedger.ts`、`src/store/assistant.ts`、`src/store/appStore.ts`、`src/components/AssistantConversation.tsx`

## 现象与根因

1. `loadAssistantState()` 拉取 `/assistant/state` 后直接合并消息，若在请求飞行期间用户刚发消息、触发心跳或执行清空/回退，迟到快照缺乏统一 `requestedAt` 与墓碑围栏，容易造成已清空消息复活或最新写入丢失。
2. `selectArticle(id)` 打开文章时，预取缓存或较慢的 `sipApi.getArticle(id)` 返回后直接执行 `articleChat.set(persistedChat)`，会覆盖正在进行中的 `askActiveArticle` 乐观提问或刚停止/回退的本地状态。
3. 学习助理的临时提问 ID（`u-tmp-*`）在后端落盘后替换为正式 ID，若不延续稳定 `sendKey`，行布局、滚动锚点与动画身份会断裂。

## 修复

1. 引入纯函数账本 `src/utils/threadLedger.ts`（`reconcileThreadSnapshot`、`reconcileChatTurnsSnapshot`、`markLiveWrite`、`markResetFence`、`sendKeyOf`）。
2. `src/store/assistant.ts`：
   - 发起读取前捕获 `requestedAt`；
   - 清空/回退时记录 `clearedAt` 与墓碑集合，拦截迟到快照复活旧消息；
   - 乐观消息替换时把 `sendKey` 延续到后端正式用户行；
   - `AssistantConversation.tsx` 的布局回调改用 `msg().sendKey || msg().id`。
3. `src/store/appStore.ts`：为 `articleChatMemory` 配套 `articleChatLedger`，`selectArticle` 预取和 `getArticle` 返回一律经 `reconcileChatTurnsSnapshot` 协调。
4. 围栏测试：`tests/ThreadLedger.test.ts` 覆盖迟到快照、墓碑防复活、`sendKey` 延续、`inFlight` 保护和 `VanishGuard` 自愈。

## 教训

- **绝不允许**把服务器拉取快照不经 `requestedAt` 对账就直接 `set()` 到实时对话数组。
- **删除/清空必须有围栏**：墓碑与 `clearedAt` 才能阻止旧请求“诈尸”。
