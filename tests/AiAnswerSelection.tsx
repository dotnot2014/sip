/**
 * [INPUT]: 挂载 AiAnswerSelectionPill 与 createAiAnswerSelectionState，模拟点击前失焦清空选区。
 * [OUTPUT]: 暴露 seed / seed-and-clear-soon / seed-and-fast-clear / outside-area 按钮与 quote / note 回执文本，供 AiAnswerSelection.test.tsx 验证三枚浮条按钮均可响应、写入剪贴板且点外部可收起。
 * [POS]: Isolated headless UI fixture for AI answer selection pill click-race regression
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import {
  AiAnswerSelectionPill,
  createAiAnswerSelectionState,
} from "../src/components/AiChatPrimitives";

const selectionState = createAiAnswerSelectionState(260);
const quotedText = signal("");
const notedText = signal("");

const sampleText = "反模式就是那种看起来像标准写法的坑。";
const sampleBounds = { origin: { x: 180, y: 260 }, size: { width: 220, height: 32 } };

function App() {
  return (
    <Window id="main" title="AiAnswerSelection Fixture" defaultSize={{ width: 640, height: 480 }}>
      <View class="flex-1 bg-background p-4 gap-3">
        <View class="flex-row flex-wrap gap-2">
          <View
            testID="seed-selection"
            role="button"
            onPress={() =>
              selectionState.onSelectionChange({
                text: sampleText,
                pageBounds: sampleBounds,
                dragging: false,
              })
            }
          >
            <Text>模拟选中</Text>
          </View>
          <View
            testID="seed-and-clear-soon"
            role="button"
            onPress={() => {
              selectionState.onSelectionChange({
                text: sampleText,
                pageBounds: sampleBounds,
                dragging: false,
              });
              setTimeout(() => {
                selectionState.onSelectionChange({
                  text: "",
                  pageBounds: null,
                  dragging: false,
                });
              }, 50);
            }}
          >
            <Text>悬停后失焦</Text>
          </View>
          <View
            testID="seed-and-fast-clear"
            role="button"
            onPress={() => {
              selectionState.onSelectionChange({
                text: sampleText,
                pageBounds: sampleBounds,
                dragging: false,
              });
              setTimeout(() => {
                selectionState.onSelectionChange({
                  text: "",
                  pageBounds: null,
                  dragging: false,
                });
              }, 10);
            }}
          >
            <Text>快速失焦</Text>
          </View>
          <View testID="outside-area" role="button" onPress={() => {}}>
            <Text>空白区域</Text>
          </View>
        </View>
        <Text testID="quoted-out">{`quoted:${quotedText()}`}</Text>
        <Text testID="noted-out">{`noted:${notedText()}`}</Text>
        <AiAnswerSelectionPill
          state={selectionState}
          onQuoteAsk={(text) => quotedText.set(text)}
          onSaveNote={(text) => notedText.set(text)}
        />
      </View>
    </Window>
  );
}

mount(() => <App />);
