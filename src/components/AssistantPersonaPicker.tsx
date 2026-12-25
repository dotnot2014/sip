/**
 * [INPUT]: assistant 提供预设与读者自定的名字、头像。i18n 提供各位助理的阅读特长。
 * [OUTPUT]: AssistantPersonaPicker 显示含当前助理的三张卡。limitPersonaText 统一名字和性格的字数上限。
 * [POS]: 首访和切换页共用选择器。调用方决定何时保存选择。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Image, signal, Text, View } from "nsh";
import { assistantConfig, assistantPresets } from "../store/assistant";
import type { AssistantPreset } from "../types";
import { resolveAssistantAvatarSource } from "../utils/assistantPersonas";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { Check, ChevronDown, ChevronUp, Ico } from "./Icons";

const rowSize = 3;
const specialties: Record<string, () => string> = {
  "shiba-editor": () => t("assistant.partnerHighlights"),
  "cat-scholar": () => t("assistant.partnerNotes"),
  "fox-host": () => t("assistant.partnerPodcasts"),
  "owl-night": () => t("assistant.partnerRecap"),
  "capybara-zen": () => t("assistant.partnerPace"),
  "clockwork-bot": () => t("assistant.partnerLog"),
  "panda-kungfu": () => t("assistant.partnerConcepts"),
  "corgi-scout": () => t("assistant.partnerAngles"),
  "otter-angler": () => t("assistant.partnerDeepReads"),
};

// 与 Rust 的 chars().take() 对齐，避免截断补充平面的字符。
export function limitPersonaText(value: string, max: number) {
  return Array.from(value).slice(0, max).join("");
}

export function AssistantPersonaPicker(props: {
  onboarding?: boolean;
  selected: () => string;
  disabled: () => boolean;
  onSelect: (id: string) => void;
  expanded: () => boolean;
  onToggle: () => void;
}) {
  const compact = signal(false);
  const toggleLabel = () => props.expanded() ? t("assistant.partnersLess") : t("assistant.partnersAll", { n: assistantPresets().length });
  const rows = computed(() => {
    const presets = assistantPresets();
    const index = presets.findIndex(p => p.id === props.selected());
    const cards = props.expanded() ? presets : index >= rowSize
      ? [presets[index]!, ...presets.slice(0, rowSize - 1)] : presets.slice(0, rowSize);
    const groups: AssistantPreset[][] = [];
    for (let i = 0; i < cards.length; i += rowSize) groups.push(cards.slice(i, i + rowSize));
    return groups;
  });

  function card(preset: AssistantPreset) {
    const chosen = () => props.selected() === preset.id;
    const saved = () => assistantConfig().personas?.[preset.id];
    const name = () => saved()?.name?.trim() || preset.defaultName;
    const tag = () => specialties[preset.id]?.() ?? preset.tag;
    const size = () => compact() ? 38 : 48;
    return (
      <View
        testID={(props.onboarding ? "onboard-preset-" : "persona-card-") + preset.id}
        role="button" accessibilityLabel={name() + " · " + tag()}
        accessibilityState={{ selected: chosen(), disabled: props.disabled() }}
        onPress={() => { if (!props.disabled()) props.onSelect(preset.id); }}
        style={{ cursor: "pointer" }}
        class={`relative flex-1 min-w-0 rounded-xl border items-center active:opacity-75
          ${compact() ? "gap-1 py-2.5 px-1" : "gap-2 py-3 px-2"}
          ${chosen() ? "border-sip-dot/60 bg-sip-dot/[0.06]" : "border-border bg-background hover:bg-accent/50"}`}
      >
        <View class="rounded-full bg-sip-dot/15 items-center justify-center"
          style={{ position: "absolute", top: 5, right: 5, width: 15, height: 15, opacity: chosen() ? 1 : 0 }}>
          <Ico icon={Check} size={10.5} class={SIP_ACCENT.text} />
        </View>
        <View class="rounded-full overflow-hidden border border-border/70 bg-muted"
          style={{ width: size(), height: size(), flexShrink: 0 }}>
          <Image src={resolveAssistantAvatarSource(saved()?.avatar?.trim() || preset.avatar)}
            style={{ width: size(), height: size() }} class="object-cover" />
        </View>
        <View class="w-full items-center gap-0.5 min-w-0">
          <Text class="text-[13px] font-semibold text-foreground text-center line-clamp-1">{name()}</Text>
          <Text class="text-[11px] leading-[15px] text-muted-foreground text-center">{tag()}</Text>
        </View>
      </View>
    );
  }

  return (
    <View class="self-stretch min-w-0 gap-2.5" onLayout={e => compact.set(e.bounds.size.width < 410)}>
      <View class="gap-1">
        <View class="flex-row items-center gap-2">
          <Text class={props.onboarding
            ? "flex-1 min-w-0 text-[16px] font-semibold text-foreground"
            : "flex-1 min-w-0 text-[12px] font-medium text-muted-foreground"}>
            {props.onboarding ? t("assistant.onboardTitle") : t("assistant.choosePartner")}
          </Text>
          <If when={assistantPresets().length > rowSize}>
            <View testID={props.onboarding ? "onboard-toggle-all-btn" : "persona-toggle-all-btn"}
              role="button" accessibilityLabel={toggleLabel()} accessibilityState={{ expanded: props.expanded() }}
              onPress={props.onToggle} style={{ cursor: "pointer", flexShrink: 0 }}
              class="flex-row items-center gap-1 rounded-md px-2 py-1.5 hover:bg-accent active:opacity-75">
              <Text class="text-[11.5px] font-medium text-foreground/80">{toggleLabel()}</Text>
              <Ico icon={props.expanded() ? ChevronUp : ChevronDown} size={12.5} class="text-muted-foreground" />
            </View>
          </If>
        </View>
        <If when={!!props.onboarding}>
          <Text class="text-[12.5px] leading-[18px] text-muted-foreground">{t("assistant.onboardSubtitle")}</Text>
        </If>
      </View>
      {rows().map(row => (
        <View class={compact() ? "flex-row gap-1.5" : "flex-row gap-2.5"}>
          {row.map(card)}
          {Array.from({ length: rowSize - row.length }).map(() => <View class="flex-1 min-w-0" />)}
        </View>
      ))}
    </View>
  );
}
