/**
 * [INPUT]: StreamList 和 LocalFolderDialog 提供实际列表与两种弹窗。只替换文件选择和目录发现。
 * [OUTPUT]: 最小列宽的剪藏列表。保留导入入口，可切换列表宽度。
 * [POS]: 复现 Windows 中栏，避免测试接触本机文件。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { locale, mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { applySipUiLanguage } from "../src/utils/i18n";
import { sipApi } from "../src/api/client";
import { StreamList } from "../src/components/StreamList";
import { LocalFolderDialog } from "../src/components/SettingsObsidianPanel";
import { activeChannel, streamWidth } from "../src/store/appStore";

applySipUiLanguage(locale());
const picked = signal(false);
activeChannel.set({ mode: "clips", label: "剪藏与导入" });
streamWidth.set(250);
sipApi.pickLocalMediaFiles = async () => {
  picked.set(true);
  return { paths: [] };
};
sipApi.discoverObsidianVaults = async () => ({ vaults: [] });

mount(() => (
  <Window id="main" title="Sip" defaultSize={{ width: 820, height: 640 }}>
    <View class="flex-1 flex-row bg-background">
      <StreamList sidebarInline />
      <View class="flex-1 border-l border-border items-center justify-center gap-3">
        <If when={picked()}><Text testID="picker-opened">已请求选择本地文件</Text></If>
        <View testID="resize" role="button" onPress={() => streamWidth.update(w => w === 250 ? 400 : 250)}>
          <Text class="text-muted-foreground">切换栏宽</Text>
        </View>
      </View>
      <LocalFolderDialog />
    </View>
  </Window>
));
