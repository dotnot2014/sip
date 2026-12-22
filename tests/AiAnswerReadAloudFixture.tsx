/**
 * [INPUT]: depends on mount, Text, View from "nsh", Window from "nsh/desktop", AiAnswerActionBar from ../src/components/AiChatPrimitives, sipTts from ../src/utils/ttsController, toastMessage from ../src/store/appStore
 * [OUTPUT]: Minimal headless fixture switching from a code-only answer to a prose answer with read-aloud buttons
 * [POS]: Companion fixture for tests/AiAnswerReadAloud.test.tsx
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AiAnswerActionBar } from "../src/components/AiChatPrimitives";
import { sipTts } from "../src/utils/ttsController";
import { toastMessage } from "../src/store/appStore";

function AiAnswerReadAloudFixture() {
  const prose = signal(false);
  return (
    <View class="p-6 gap-6 bg-background">
      <View testID="show-prose" role="button" onPress={() => prose.set(true)}>
        <Text>answer:{prose() ? "prose" : "code"}</Text>
      </View>
      <If
        when={prose()}
        else={<AiAnswerActionBar modelLabel={() => "code"} content={() => "```mindmap\n# 只有图\n```"} />}
      >
        <AiAnswerActionBar modelLabel={() => "prose"} content={() => "## 结论\n\n- 通用模型决定上限。\n- 稳定运营决定下限。"} />
      </If>
      <Text>tts-owner:{sipTts.ownerId()?.startsWith("ai-answer:") ? "answer" : "none"}</Text>
      <Text>toast:{toastMessage()?.text ?? ""}</Text>
    </View>
  );
}

mount(() => (
  <Window id="main" title="AiAnswerReadAloud" defaultSize={{ width: 900, height: 600 }}>
    <AiAnswerReadAloudFixture />
  </Window>
));
