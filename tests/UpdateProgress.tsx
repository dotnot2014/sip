/**
 * [INPUT]: SettingsAboutSection 和 updaterState。使用固定版本和合成进度。
 * [OUTPUT]: 在同一窗口推进传输、准备安装和退出安装。
 * [POS]: UpdateProgress.test.tsx 使用真实更新组件，不调用系统安装器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { mount, Scroll, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { SettingsAboutSection } from "../src/components/SettingsAboutPanel";
import { updaterState } from "../src/store/updater";
import { formatUpdateProgressText } from "../src/utils/updater";

const update = { kind: "app" as const, version: "1.2.3", canInstall: true, url: "", shell: false };
function progress(pct: number) {
  const { text } = formatUpdateProgressText(pct * 1e6, 100e6,
    pct > 8 ? { speedBps: 13e6, etaSeconds: 25 } : {});
  updaterState.set({ ...updaterState(), phase: "downloading", update, pct, progressText: text });
}

function advance() {
  const state = updaterState();
  if (state.phase === "preparing") {
    updaterState.set({ ...state, phase: "scheduled", progressText: "已就绪" });
  } else if (state.pct >= 97) {
    updaterState.set({ ...state, phase: "preparing", pct: 100, progressText: "准备安装" });
  } else {
    progress(state.pct + 8);
  }
}

progress(1);
mount(() => (
  <Window id="main" title="更新进度" defaultSize={{ width: 680, height: 850 }}>
    <View class="flex-1 bg-background">
      <View role="button" testID="step" onPress={advance}>
        <Text>{() => `下一步 ${updaterState().pct}`}</Text>
      </View>
      <Scroll class="flex-1"><SettingsAboutSection /></Scroll>
    </View>
  </Window>
));
