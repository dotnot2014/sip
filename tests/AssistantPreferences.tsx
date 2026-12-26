/**
 * [INPUT]: 与 AssistantStudy 同序载入首访和早报模块。助理偏好弹窗和本机 RPC 替身。合成的 Markdown 带独立正文。
 * [OUTPUT]: 按场景固定记忆版本。回显提交内容。模拟保存前新到的阅读记忆和配置变化。
 * [POS]: 偏好与提醒的测试入口。仅使用内存数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { mount, Storage, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { AssistantMemoryModal } from "../src/components/AssistantMemoryModal";
import { activeAssistantPersona, assistantConfig, assistantMemoryModalOpen } from "../src/store/assistant";
import type { AssistantMemoryFiles } from "../src/types";

const saveOutput = signal("");
let files: AssistantMemoryFiles = {
  assistantMarkdown: "", heartbeatMarkdown: "现有提醒备注",
  userProfileMarkdown: "手写读者档案",
  memoryMarkdown: "# 现有记忆\n\n## 关注领域\n- 水生态\n\n## 伴读与回答风格\n保留这一段正文。\n",
  dailyLogs: [],
};
let reads = 0;
assistantConfig.set({ ...assistantConfig(), quietHoursStart: 22, quietHoursEnd: 8, dailyProactiveCap: 2 });

sipApi.getAssistantMemoryFiles = async () => {
  if (++reads === 2 && !await Storage.getItem("memory.stable")) files = { ...files, memoryMarkdown: `${files.memoryMarkdown}\n其他窗口刚添加的正文。\n` };
  return files;
};
sipApi.updateAssistantConfig = async (payload) => {
  saveOutput.set(JSON.stringify(payload));
  return { config: { ...assistantConfig(), ...payload }, activePersona: activeAssistantPersona(),
    presets: [], messages: [], unreadCount: 0 };
};

function Harness() {
  return <Window id="main" title="偏好回归" defaultSize={{ width: 650, height: 570 }}>
    <View class="flex-1 bg-background p-3 gap-2">
      <View testID="prefs-open" role="button" onPress={() => assistantMemoryModalOpen.set(true)}><Text>打开偏好</Text></View>
      <Text>{`SAVED:${saveOutput()}`}</Text>
      <AssistantMemoryModal />
    </View>
  </Window>;
}

mount(Harness);
