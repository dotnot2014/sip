/**
 * [INPUT]: 独立加载回答操作栏。AiAnswerActionBar 渲染回答操作。sipTts 提供真实启动和停止。
 * [OUTPUT]: 模拟慢合成与两句音频。用测试按钮模拟换句和另一条回答接管。
 * [POS]: AnswerSpeech.test.tsx 在独立窗口量取朗读和更多按钮的位置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { locale, mount, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { AiAnswerActionBar } from "../src/components/AiChatPrimitives";
import { applySipUiLanguage } from "../src/utils/i18n";
import { applySipAppearance } from "../src/utils/tokens";
import { sipTts } from "../src/utils/ttsController";

applySipUiLanguage(locale());
applySipAppearance();
sipApi.synthesizeBookTts = async ({ text }) => {
  if (await Storage.getItem("speech.audio")) {
    return { filePath: text.includes("合上书") ? "/tmp/sip-first.wav" : "/tmp/sip-next.wav" };
  }
  return new Promise<never>(() => {});
};
const content = () => "合上书，试着用自己的话复述。这次记住了哪些细节？";
mount(() => (
  <Window id="main" title="Sip" defaultSize={{ width: 360, height: 220 }}>
    <View class="flex-1 p-4 gap-3 bg-background">
      <Text class="text-foreground">{content()}</Text>
      <AiAnswerActionBar content={content} readAloudOwnerId={() => "assistant:one"}
        onSaveNote={() => {}} onSaveAnswerOnly={() => {}} onRegenerate={() => {}} />
      <View class="flex-row gap-3">
        {(["loading", "playing"] as const).map(state =>
          <View role="button" testID={state} onPress={() => sipTts.state.set(state)}>
            <Text class="text-foreground">{state}</Text>
          </View>)}
        <View role="button" testID="other" onPress={() => sipTts.ownerId.set("assistant:two")}>
          <Text class="text-foreground">other</Text>
        </View>
      </View>
      <Text class="text-muted-foreground">{(sipTts.ownerId() ?? "none") + "/" + sipTts.state()}</Text>
    </View>
  </Window>
));
