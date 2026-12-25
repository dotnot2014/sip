/**
 * [INPUT]: SettingsJump 接收设置卡片位置。depends on nsh primitives (signal, Text, View), Input from "nsh/base", sipApi, appStore (notify), Icons, SipButton
 * [OUTPUT]: exports SettingsAnkiCard for configuring AnkiConnect URL/deck, testing connection, and syncing all vocabulary words
 * [POS]: Mounted inside SettingsIntegrationsPanel (extracted from SettingsBooksPanel to reflect cross-modal vocab scope)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { settingAnchor } from "./SettingsJump";
import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import { SIP_ACCENT } from "../utils/tokens";
import { Check, Ico } from "./Icons";
import { SipButton } from "./SipButton";

export function SettingsAnkiCard() {
  const ankiUrl = signal("http://127.0.0.1:8765");
  const ankiDeck = signal("Sip · 细品生词本");
  const ankiTesting = signal(false);
  const ankiSyncing = signal(false);
  const ankiStatus = signal<string | null>(null);

  return (
    <View testID="settings-target-anki" ref={settingAnchor("anki")} class="rounded-2xl border border-border bg-card p-5 gap-3.5">
      <View class="flex-row items-center gap-2">
        <Ico icon={Check} size={14} class={SIP_ACCENT.icon} />
        <Text class="text-[14px] font-semibold text-foreground">同步生词到 Anki</Text>
        <Text class="text-[11.5px] text-muted-foreground">· 插件码 2055492159</Text>
      </View>
      <Text class="text-[12px] text-muted-foreground">
        将书籍、文章与音视频学习中收藏的生词卡片批量推送到桌面端 Anki。
      </Text>
      <View class="flex-row gap-2">
        <View class="flex-1">
          <Input
            value={ankiUrl()}
            onChange={(e) => {
              const v = e.value;
              ankiUrl.set(v);
            }}
            placeholder="http://127.0.0.1:8765"
            class="h-9 rounded-lg border border-border bg-sidebar px-3 text-[12.5px] text-foreground"
          />
        </View>
        <View class="flex-1">
          <Input
            value={ankiDeck()}
            onChange={(e) => {
              const v = e.value;
              ankiDeck.set(v);
            }}
            placeholder="牌组名（如 Sip · 细品生词本）"
            class="h-9 rounded-lg border border-border bg-sidebar px-3 text-[12.5px] text-foreground"
          />
        </View>
      </View>
      <View class="flex-row items-center gap-2">
        <SipButton
          label="测试连接"
          loading={() => ankiTesting()}
          variant="secondary"
          onPress={async () => {
            ankiTesting.set(true);
            ankiStatus.set(null);
            try {
              const res = await sipApi.ankiSync({
                url: ankiUrl().trim(),
                deck: ankiDeck().trim(),
                testOnly: true,
              });
              ankiStatus.set(`✓ 连接成功（AnkiConnect v${String(res.version ?? 6)}）`);
            } catch (e) {
              ankiStatus.set(`连接失败：${String(e)}`);
            } finally {
              ankiTesting.set(false);
            }
          }}
        />
        <SipButton
          label="同步全部生词"
          loading={() => ankiSyncing()}
          variant="primary"
          onPress={async () => {
            ankiSyncing.set(true);
            ankiStatus.set(null);
            try {
              const res = await sipApi.ankiSync({
                url: ankiUrl().trim(),
                deck: ankiDeck().trim(),
              });
              ankiStatus.set(
                `✓ 同步完成：新增 ${res.added ?? 0} 词，跳过已存在 ${res.skipped ?? 0} 词`
              );
              notify(`已同步 ${res.added ?? 0} 个生词到 Anki`);
            } catch (e) {
              ankiStatus.set(`同步失败：${String(e)}`);
            } finally {
              ankiSyncing.set(false);
            }
          }}
        />
      </View>
      <If when={Boolean(ankiStatus())}>
        <Text class="text-[12px] text-muted-foreground">{ankiStatus()}</Text>
      </If>
    </View>
  );
}
