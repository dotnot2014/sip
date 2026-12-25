/**
 * [INPUT]: 挂载真实回答复制按钮 AiAnswerActionBar。mounts AiArtifactMessage with a 2-column and a 5-column Markdown table inside a headless NSH Window
 * [OUTPUT]: exposes chat-md-table-compact and chat-md-table-grid testIDs for responsive breakpoint verification
 * [POS]: Isolated UI fixture for ChatMarkdownTable zero-horizontal-scroll verification
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, Scroll, View } from "nsh";
import { Window } from "nsh/desktop";
import { AiAnswerActionBar } from "../src/components/AiChatPrimitives";
import { AiArtifactMessage } from "../src/components/AiArtifactCard";

const TWO_COL_MD = [
  "先看结论：",
  "",
  "| 核心观点 | 关键事实或数据 |",
  "| --- | --- |",
  "| **1. 转向精准可控性** | 30 秒广告仅耗 90 积分 |",
  "| **2. 3D 预演更稳** | 这段较长的表格说明应在栏内自动换行，切换到更宽的视图后仍然可以读完最后一行。 |",
].join("\n");

const FIVE_COL_MD = [
  "| 方案 | 成本 | 速度 | 可控性 | 备注 |",
  "| --- | --- | --- | --- | --- |",
  "| 方案 A | 低 | 快 | 中 | 适合快速验证 |",
].join("\n");

function App() {
  return (
    <Window id="main" title="ChatMarkdownTable Fixture">
      <Scroll class="flex-1 bg-background">
        <View class="p-4 gap-4">
          <View testID="fixture-two-col" class="w-full min-w-0">
            <AiArtifactMessage markdown={() => TWO_COL_MD} />
            <AiAnswerActionBar content={() => TWO_COL_MD} />
          </View>
          <View testID="fixture-five-col" class="w-full min-w-0">
            <AiArtifactMessage markdown={() => FIVE_COL_MD} />
          </View>
        </View>
      </Scroll>
    </Window>
  );
}

mount(() => <App />);
