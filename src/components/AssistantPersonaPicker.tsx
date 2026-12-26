/**
 * [INPUT]: assistant 提供 3 位默认助理与用户创建的自定义助理。assistantPersonas 提供头像解析与自定义数量上限。i18n 提供各位助理/模板的短标签。
 * [OUTPUT]: AssistantPersonaPicker 在首访显示 3 张默认卡，在管理页显示 3 张默认卡 + 自定义助理 +「新建助理」卡片。导出 personaSpecialtyLabel 与 limitPersonaText。
 * [POS]: 首访和切换页共用选择器。调用方决定何时保存选择或打开创建流程。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Image, signal, Text, View } from "nsh";
import { assistantConfig, assistantPresets } from "../store/assistant";
import {
  findAssistantTemplate,
  MAX_CUSTOM_PERSONAS,
  resolveAssistantAvatarSource,
} from "../utils/assistantPersonas";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { Check, Ico, Plus } from "./Icons";

const specialties: Record<string, () => string> = {
  "shiba-editor": () => t("assistant.partnerHighlights"),
  "cat-scholar": () => t("assistant.partnerNotes"),
  "capybara-zen": () => t("assistant.partnerPace"),
  "fox-host": () => t("assistant.partnerPodcasts"),
  "owl-night": () => t("assistant.partnerRecap"),
  "clockwork-bot": () => t("assistant.partnerLog"),
  "panda-kungfu": () => t("assistant.partnerConcepts"),
  "corgi-scout": () => t("assistant.partnerAngles"),
  "otter-angler": () => t("assistant.partnerDeepReads"),
};

export function personaSpecialtyLabel(id?: string | null, fallback = ""): string {
  if (id && specialties[id]) return specialties[id]!();
  return fallback;
}

// 与 Rust 的 chars().take() 对齐，避免截断补充平面的字符。
export function limitPersonaText(value: string, max: number) {
  return Array.from(value).slice(0, max).join("");
}

type PickerEntry =
  | {
      kind: "persona";
      id: string;
      name: string;
      avatar: string;
      tag: string;
    }
  | {
      kind: "create";
      id: "__create__";
    };

export function AssistantPersonaPicker(props: {
  onboarding?: boolean;
  selected: () => string;
  disabled: () => boolean;
  onSelect: (id: string) => void;
  onCreatePress?: () => void;
}) {
  const compact = signal(false);
  const rowSize = computed(() => {
    if (props.onboarding) return 3;
    return compact() ? 2 : 4;
  });

  const entries = computed<PickerEntry[]>(() => {
    const cfg = assistantConfig();
    const list: PickerEntry[] = assistantPresets().map((preset) => {
      const saved = cfg.personas?.[preset.id];
      return {
        kind: "persona",
        id: preset.id,
        name: saved?.name?.trim() || preset.defaultName,
        avatar: saved?.avatar?.trim() || preset.avatar,
        tag: personaSpecialtyLabel(preset.id, preset.tag),
      };
    });
    if (!props.onboarding) {
      const customs = cfg.customPersonas ?? [];
      for (const item of customs) {
        const tpl = findAssistantTemplate(item.templateId);
        list.push({
          kind: "persona",
          id: item.id,
          name: item.name?.trim() || tpl?.defaultName || "自定义助理",
          avatar: item.avatar?.trim() || tpl?.avatar || "preset:shiba-editor",
          tag: personaSpecialtyLabel(item.templateId, item.tag || tpl?.tag || ""),
        });
      }
      if (props.onCreatePress && customs.length < MAX_CUSTOM_PERSONAS) {
        list.push({ kind: "create", id: "__create__" });
      }
    }
    return list;
  });

  const rows = computed(() => {
    const size = rowSize();
    const all = entries();
    const groups: PickerEntry[][] = [];
    for (let i = 0; i < all.length; i += size) {
      groups.push(all.slice(i, i + size));
    }
    return groups;
  });

  function personaCard(entry: Extract<PickerEntry, { kind: "persona" }>) {
    const chosen = () => props.selected() === entry.id;
    const size = () => (compact() ? 38 : props.onboarding ? 48 : 44);
    return (
      <View
        testID={(props.onboarding ? "onboard-preset-" : "persona-card-") + entry.id}
        role="button"
        accessibilityLabel={entry.name + " · " + entry.tag}
        accessibilityState={{ selected: chosen(), disabled: props.disabled() }}
        onPress={() => {
          if (!props.disabled()) props.onSelect(entry.id);
        }}
        style={{ cursor: "pointer" }}
        class={`relative flex-1 min-w-0 rounded-xl border items-center active:opacity-75
          ${compact() ? "gap-1 py-2.5 px-1" : "gap-1.5 py-2.5 px-2"}
          ${chosen() ? "border-sip-dot/60 bg-sip-dot/[0.06]" : "border-border bg-background hover:bg-accent/50"}`}
      >
        <View
          class="rounded-full bg-sip-dot/15 items-center justify-center"
          style={{ position: "absolute", top: 5, right: 5, width: 15, height: 15, opacity: chosen() ? 1 : 0 }}
        >
          <Ico icon={Check} size={10.5} class={SIP_ACCENT.text} />
        </View>
        <View
          class="rounded-full overflow-hidden border border-border/70 bg-muted"
          style={{ width: size(), height: size(), flexShrink: 0 }}
        >
          <Image
            src={resolveAssistantAvatarSource(entry.avatar)}
            style={{ width: size(), height: size() }}
            class="object-cover"
          />
        </View>
        <View class="w-full items-center gap-0.5 min-w-0">
          <Text class="text-[12.5px] font-semibold text-foreground text-center line-clamp-1">
            {entry.name}
          </Text>
          <Text class="text-[11px] leading-[15px] text-muted-foreground text-center line-clamp-1">
            {entry.tag}
          </Text>
        </View>
      </View>
    );
  }

  function createCard() {
    const size = () => (compact() ? 38 : 44);
    return (
      <View
        testID="persona-create-card"
        role="button"
        accessibilityLabel={t("assistant.partnerCreateCard")}
        accessibilityState={{ disabled: props.disabled() }}
        onPress={() => {
          if (!props.disabled()) props.onCreatePress?.();
        }}
        style={{ cursor: "pointer" }}
        class={`relative flex-1 min-w-0 rounded-xl border border-dashed border-border bg-background/60 hover:bg-accent/50 items-center active:opacity-75
          ${compact() ? "gap-1 py-2.5 px-1" : "gap-1.5 py-2.5 px-2"}`}
      >
        <View
          class="rounded-full border border-dashed border-border/90 bg-muted/40 items-center justify-center"
          style={{ width: size(), height: size(), flexShrink: 0 }}
        >
          <Ico icon={Plus} size={18} class="text-muted-foreground" />
        </View>
        <View class="w-full items-center gap-0.5 min-w-0">
          <Text class="text-[12.5px] font-medium text-foreground text-center line-clamp-1">
            {t("assistant.partnerCreateCard")}
          </Text>
          <Text class="text-[11px] leading-[15px] text-muted-foreground text-center line-clamp-1">
            {t("assistant.partnerCreateHint")}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View
      class="self-stretch min-w-0 gap-2.5"
      onLayout={(e) => compact.set(e.bounds.size.width < (props.onboarding ? 410 : 450))}
    >
      <View class="gap-1">
        <Text
          class={
            props.onboarding
              ? "text-[16px] font-semibold text-foreground"
              : "text-[12px] font-medium text-muted-foreground"
          }
        >
          {props.onboarding ? t("assistant.onboardTitle") : t("assistant.choosePartner")}
        </Text>
        <If when={!!props.onboarding}>
          <Text class="text-[12.5px] leading-[18px] text-muted-foreground">
            {t("assistant.onboardSubtitle")}
          </Text>
        </If>
      </View>
      {rows().map((row) => (
        <View class={compact() ? "flex-row gap-1.5" : "flex-row gap-2.5"}>
          {row.map((entry) => (entry.kind === "create" ? createCard() : personaCard(entry)))}
          {Array.from({ length: rowSize() - row.length }).map(() => (
            <View class="flex-1 min-w-0" />
          ))}
        </View>
      ))}
    </View>
  );
}
