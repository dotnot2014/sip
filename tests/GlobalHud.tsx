/**
 * [INPUT]: NSH 测试剪贴板、真实剪藏动作和内存写入结果。
 * [OUTPUT]: 延迟完成网页剪藏，显示桌面和应用内两条反馈通道的状态与「查看」直达入口。
 * [POS]: GlobalHud.test 模拟主窗口前后台切换、HUD 查看直达与卡片关闭。无网络抓取或个人剪藏写入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { GlobalShortcutHud } from "../src/components/GlobalShortcutHud";
import { dismissToast, toastMessage } from "../src/store/appStore";
import { globalHudMessage } from "../src/store/globalHud";
import { triggerGlobalClipboardClip, type ClipUrlFolderResult } from "../src/utils/globalClipper";
import "../src/store/firstTouch";

const openedTitle = signal("");

sipApi.clipUrlToFolder = async url => {
  await new Promise(resolve => setTimeout(resolve, 600));
  if (url.includes("fail")) throw new Error("示例网页不可用");
  return { title: "测试文章", url, ok: true } as ClipUrlFolderResult;
};
function clip() {
  void triggerGlobalClipboardClip({
    notify: () => {}, saveSnippet: async () => {}, subscribeMediaUrl: async () => {},
  });
}
function clipWithView() {
  void triggerGlobalClipboardClip({
    notify: () => {},
    saveSnippet: async () => {},
    subscribeMediaUrl: async () => {},
    onOpenClippedArticle: res => {
      Window.get("main")?.focus();
      openedTitle.set(res.title);
    },
  });
}

mount(() => <Window id="main" closeOnPress={false} onClosePress={() => {
  Window.get("main")?.hide();
  setTimeout(clip, 50);
}}>
  <View>
    <View testID="clip" onPress={clip}><Text>剪藏</Text></View>
    <View testID="clip-with-view" onPress={clipWithView}><Text>剪藏并可查看</Text></View>
    <Text>{globalHudMessage()?.title ?? "无桌面提示"}</Text>
    <Text>{toastMessage()?.text ?? "无应用提示"}</Text>
    <If when={Boolean(toastMessage()?.action)}>
      <View
        testID="toast-action"
        onPress={() => {
          const act = toastMessage()?.action;
          dismissToast();
          act?.onPress();
        }}
      >
        <Text>{toastMessage()?.action?.label ?? ""}</Text>
      </View>
    </If>
    <Text>{openedTitle() ? `已打开：${openedTitle()}` : "未打开文章"}</Text>
    <GlobalShortcutHud/>
  </View>
</Window>);
