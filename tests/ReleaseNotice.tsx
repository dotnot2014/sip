/**
 * [INPUT]: 界面语言、内置版本说明、appStore 和 UpdateWhatsNewCard。
 * [OUTPUT]: 在最小桌面窗口里呈现 0.5.4 离线说明。
 * [POS]: 隔离网络和实际安装版本。只走手动查看及关闭路径。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { locale, mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { UpdateWhatsNewCard } from "../src/components/UpdateWhatsNewCard";
import { postUpdateNotice } from "../src/store/appStore";
import { applySipUiLanguage } from "../src/utils/i18n";
import { buildCurrentVersionNotice } from "../src/utils/whatsNew";

applySipUiLanguage(locale());
postUpdateNotice.set(buildCurrentVersionNotice({
  version: "0.5.4", build: 35, releaseKey: "0.5.4#35", kind: "app",
}));

mount(() => <Window id="main" title="版本说明" defaultSize={{ width: 1080, height: 680 }}>
  <View class="flex-1 bg-background">
    <UpdateWhatsNewCard walking={() => false} />
  </View>
</Window>);
