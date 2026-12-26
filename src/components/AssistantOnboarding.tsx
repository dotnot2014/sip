/**
 * [INPUT]: AssistantPersonaPicker 提供三位默认助理预览。assistant 保存选择并按编号上传本地头像。
 * [OUTPUT]: 首屏三选一即可开始阅读。切换保留各自的名字草稿。开始时只保存选中的名字。
 * [POS]: 助理对话页首访卡。选择在开始阅读时生效。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, View } from "nsh";
import { Input } from "nsh/base";
import {
  activeAssistantPersona,
  assistantAvatarPicking,
  assistantConfig,
  assistantPresets,
  pickLocalAssistantAvatar,
  updateAssistantConfig,
} from "../store/assistant";
import { companionPrefs, notify } from "../store/appStore";
import { findAssistantPreset } from "../utils/assistantPersonas";
import { t } from "../utils/i18n";
import { AssistantPersonaPicker, limitPersonaText } from "./AssistantPersonaPicker";
import { FolderOpen } from "./Icons";
import { SipButton } from "./SipButton";

export function AssistantOnboarding(props: { compact: () => boolean }) {
  const initialId = () => {
    const active = assistantConfig().activePersonaId;
    const match = assistantPresets().find((p) => p.id === active);
    return match ? match.id : assistantPresets()[0]?.id ?? "shiba-editor";
  };
  const selected = signal(initialId());
  const names = signal<Record<string, string>>({});
  const name = () =>
    names()[selected()] ??
    (assistantConfig().personas?.[selected()]?.name?.trim() || findAssistantPreset(selected()).defaultName);
  const saving = signal(false);
  const busy = () => saving() || assistantAvatarPicking();
  const stacked = signal(false);

  async function start() {
    if (busy()) return;
    saving.set(true);
    try {
      const id = selected();
      const value = name().trim();
      const ok = await updateAssistantConfig({
        onboarded: true,
        activePersonaId: id,
        personaOverride: { id, name: value === findAssistantPreset(id).defaultName ? "" : value },
      });
      if (ok) notify(t("assistant.partnerStarted", { name: activeAssistantPersona().name }));
    } finally {
      saving.set(false);
    }
  }

  return (
    <View class="w-full" style={{ maxWidth: companionPrefs().assistantMaxWidth }}>
      <View
        testID="assistant-onboarding-card"
        class={`rounded-2xl border border-border bg-card ${props.compact() ? "p-3 gap-3" : "p-5 gap-4"}`}
      >
        <AssistantPersonaPicker
          onboarding
          selected={selected}
          disabled={busy}
          onSelect={(id) => selected.set(id)}
        />
        <View
          class={stacked() ? "gap-2" : "flex-row items-center gap-2"}
          onLayout={(e) => stacked.set(e.bounds.size.width < 390)}
        >
          <Input
            testID="onboard-name-input"
            accessibilityLabel={t("assistant.namePartner")}
            value={name()}
            onChange={(e) =>
              names.update((prev) => ({ ...prev, [selected()]: limitPersonaText(e.value, 16) }))
            }
            placeholder={t("assistant.namePartner")}
            selectTextOnFocus
            readonly={saving()}
            class={`${stacked() ? "w-full" : "flex-1 min-w-0"} h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground`}
          />
          <View class="flex-row flex-wrap items-center justify-between gap-2">
            <SipButton
              testID="onboard-avatar-pick-btn"
              label={() => t("assistant.pickLocalAvatar")}
              loadingLabel={t("assistant.partnerAvatarPicking")}
              size="sm"
              icon={FolderOpen}
              variant="secondary"
              loading={assistantAvatarPicking}
              disabled={saving}
              onPress={() => pickLocalAssistantAvatar(selected())}
            />
            <SipButton
              testID="onboard-confirm-btn"
              label={() => t("assistant.startReading")}
              size="sm"
              variant="primary"
              loading={saving}
              disabled={assistantAvatarPicking}
              onPress={start}
            />
          </View>
        </View>
      </View>
    </View>
  );
}
