/**
 * [INPUT]: AssistantPersonaPicker 提供九位助理。assistant 保存名字、头像与性格。assistantPersonas 定义篇幅和表达选项。
 * [OUTPUT]: 本地换图或恢复头像时保留编辑。切换与完成前保存当前助理的改动。写入失败留在原窗口。
 * [POS]: 学习助理与侧栏共用对话框。阅读记忆由偏好页独立编辑。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, Image, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  activeAssistantPersona, assistantAvatarPicking, assistantConfig, assistantPersonaModalOpen, assistantPresets,
  pickLocalAssistantAvatar, resetLocalAssistantAvatar, switchAssistantPersona, updateAssistantConfig,
} from "../store/assistant";
import type { AssistantReplyLength, AssistantStyleTraitId } from "../types";
import {
  ASSISTANT_REPLY_LENGTH_OPTIONS, ASSISTANT_STYLE_TRAIT_OPTIONS, findAssistantPreset, isPersonaStyleCustomized,
  normalizeReplyLength, resolveAssistantAvatarSource,
} from "../utils/assistantPersonas";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { AssistantPersonaPicker, limitPersonaText } from "./AssistantPersonaPicker";
import { FolderOpen, RotateCcw } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

const MAX_PROMPT_CHARS = 600;
const lengthLabels: Record<AssistantReplyLength, () => string> = {
  concise: () => t("assistant.partnerConcise"),
  balanced: () => t("assistant.partnerBalanced"),
  detailed: () => t("assistant.partnerDetailed"),
};
const traitLabels: Record<AssistantStyleTraitId, () => string> = {
  conclusion_first: () => t("assistant.partnerConclusionFirst"),
  counter_view: () => t("assistant.partnerCounterView"),
  no_fluff: () => t("assistant.partnerNoFluff"),
  link_notes: () => t("assistant.partnerLinkNotes"),
  keep_terms: () => t("assistant.partnerKeepTerms"),
  actionable: () => t("assistant.partnerActionable"),
};

interface PersonaDraft {
  id: string;
  name: string;
  replyLength: AssistantReplyLength;
  styleTraits: AssistantStyleTraitId[];
  customPrompt: string;
}

export function AssistantPersonaModal() {
  const activeId = () => assistantConfig().activePersonaId;
  const preset = () => assistantPresets().find(p => p.id === activeId()) ?? findAssistantPreset(activeId());
  const defaultPrompt = () => preset().defaultPrompt?.trim() || findAssistantPreset(activeId()).defaultPrompt?.trim() || "";
  const saved = computed<PersonaDraft>(() => {
    const ov = assistantConfig().personas?.[activeId()];
    return {
      id: activeId(), name: ov?.name?.trim() || preset().defaultName,
      replyLength: normalizeReplyLength(ov?.replyLength), styleTraits: ov?.styleTraits ?? [],
      customPrompt: ov?.customPrompt?.trim() || defaultPrompt(),
    };
  });
  // 换头像也会刷新配置。只有切换助理或保存成功，才释放对应的编辑内容。
  const draft = signal<PersonaDraft | null>(null);
  const fields = () => draft()?.id === activeId() ? draft()! : saved();
  const dirty = computed(() => {
    const value = fields();
    const old = saved();
    return (value.name.trim() || preset().defaultName) !== old.name ||
      (value.customPrompt.trim() || defaultPrompt()) !== old.customPrompt ||
      value.replyLength !== old.replyLength ||
      value.styleTraits.length !== old.styleTraits.length ||
      value.styleTraits.some(id => !old.styleTraits.includes(id));
  });
  const customized = () => isPersonaStyleCustomized(fields(), defaultPrompt());
  const hasAvatar = () => Boolean(assistantConfig().personas?.[activeId()]?.avatar?.trim());
  const expanded = signal(false);
  const width = signal(640);
  const compact = () => width() < 490;
  const saving = signal(false);
  const resetting = signal(false);
  const busy = () => saving() || resetting() || assistantAvatarPicking();
  const savedFlash = signal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clearFlash() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    savedFlash.set(false);
  }
  cleanup(() => { if (timer !== undefined) clearTimeout(timer); });

  function edit(patch: Partial<Omit<PersonaDraft, "id">>) {
    if (busy()) return;
    clearFlash();
    draft.set({ ...fields(), ...patch });
  }

  function toggleTrait(id: AssistantStyleTraitId) {
    const list = fields().styleTraits;
    edit({ styleTraits: list.includes(id) ? list.filter(key => key !== id) : [...list, id] });
  }

  function close() {
    assistantPersonaModalOpen.set(false);
    clearFlash();
    expanded.set(false);
    draft.set(null);
  }

  async function commit(action: "save" | "done" | "switch", nextId?: string) {
    if (busy() || (action === "switch" && nextId === activeId() && assistantConfig().onboarded)) return;
    saving.set(true);
    clearFlash();
    try {
      if (dirty()) {
        const value = fields();
        const name = value.name.trim();
        const prompt = value.customPrompt.trim();
        const ok = await updateAssistantConfig({
          onboarded: true,
          personaOverride: {
            id: value.id, name: name === preset().defaultName ? "" : name,
            replyLength: value.replyLength, styleTraits: value.styleTraits,
            customPrompt: prompt === defaultPrompt() ? "" : prompt,
          },
        });
        if (!ok) return;
      }
      draft.set(null);
      if (action === "done") close();
      else if (nextId) await switchAssistantPersona(nextId);
      else {
        savedFlash.set(true);
        timer = setTimeout(clearFlash, 1800);
      }
    } finally {
      saving.set(false);
    }
  }

  async function resetAvatar() {
    if (busy()) return;
    resetting.set(true);
    try { await resetLocalAssistantAvatar(activeId()); }
    finally { resetting.set(false); }
  }

  return (
    <SipDialog open={assistantPersonaModalOpen} onClose={close} closeDisabled={busy} autoFocus={false}
      title={() => t("assistant.partnerEdit")} subtitle={() => t("assistant.partnerShared")}
      closeLabel={t("assistant.partnerDismiss")} width={640} height={690} maxHeight="90%" bodyClass="flex-1 min-h-0"
      footerLeft={
        <If when={!compact()}>
          <View style={{ maxWidth: 222 }}>
            <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
              {t("assistant.partnerOnDuty", { name: activeAssistantPersona().name })}
            </Text>
          </View>
        </If>
      }
      footerRight={
        <View class="flex-row items-center gap-2">
          <SipButton testID="persona-save-btn" label={() => t("assistant.partnerSave")}
            loadingLabel={t("assistant.partnerSaving")} doneLabel={t("assistant.partnerSaved")}
            size="sm" variant={() => dirty() ? "primary" : "secondary"}
            loading={saving} done={savedFlash} disabled={() => !dirty() || busy()}
            onPress={() => commit("save")} />
          <SipButton testID="persona-done-btn" label={() => t("assistant.partnerDone")}
            size="sm" variant="secondary" disabled={busy} onPress={() => commit("done")} />
        </View>
      }
    >
      <Scroll testID="persona-scroll" smoothWheel class="flex-1 min-h-0"
        onLayout={e => width.set(e.bounds.size.width)}
        contentClass={compact() ? "px-3 py-3 gap-3" : "px-5 py-4 gap-4"}>
        <AssistantPersonaPicker selected={activeId} expanded={expanded} disabled={busy}
          onSelect={id => void commit("switch", id)} onToggle={() => expanded.update(v => !v)} />
        <View class="pt-3 border-t border-border flex-row items-center gap-3">
          <View class="rounded-full overflow-hidden border border-border/80 bg-muted"
            style={{ width: 46, height: 46, flexShrink: 0 }}>
            <Image src={resolveAssistantAvatarSource(activeAssistantPersona().avatar)}
              style={{ width: 46, height: 46 }} class="object-cover" />
          </View>
          <View class={`flex-1 min-w-0 gap-2 ${compact() ? "" : "flex-row items-center"}`}>
            <Input testID="persona-name-input" accessibilityLabel={t("assistant.namePartner")}
              value={fields().name} onChange={e => edit({ name: limitPersonaText(e.value, 16) })}
              placeholder={preset().defaultName} selectTextOnFocus readonly={busy()}
              class={`${compact() ? "w-full" : "flex-1 min-w-0"} h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground`} />
            <View class="flex-row items-center flex-wrap gap-1.5">
              <SipButton testID="persona-avatar-pick-btn" label={() => t("assistant.pickLocalAvatar")}
                loadingLabel={t("assistant.partnerAvatarPicking")} size="sm" icon={FolderOpen} variant="secondary"
                loading={assistantAvatarPicking} disabled={() => saving() || resetting()}
                onPress={() => pickLocalAssistantAvatar(activeId())} />
              <If when={hasAvatar()}>
                <SipButton testID="persona-avatar-reset-btn" label={() => t("assistant.partnerAvatarReset")}
                  size="sm" variant="ghost" loading={resetting} disabled={busy} onPress={resetAvatar} />
              </If>
            </View>
          </View>
        </View>

        <View class="gap-1.5">
          <Text class="text-[12px] font-medium text-foreground">{t("assistant.partnerLength")}</Text>
          <View class="flex-row items-center gap-2">
            {ASSISTANT_REPLY_LENGTH_OPTIONS.map(({ id }) => {
              const selected = () => fields().replyLength === id;
              return (
                <View testID={`persona-length-${id}`} role="button" accessibilityLabel={lengthLabels[id]()}
                  accessibilityState={{ selected: selected(), disabled: busy() }}
                  onPress={() => edit({ replyLength: id })} style={{ cursor: "pointer" }}
                  class={`flex-1 min-w-0 rounded-lg border px-1 py-1.5 items-center justify-center active:opacity-80
                    ${selected() ? "border-sip-dot/60 bg-sip-dot/[0.08]" : "border-border bg-background hover:bg-accent/50"}`}>
                  <Text class={`text-[12px] text-center ${selected() ? "font-medium " + SIP_ACCENT.text : "text-foreground/80"}`}>
                    {lengthLabels[id]()}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>
        <View class="gap-1.5">
          <Text class="text-[12px] font-medium text-foreground">{t("assistant.partnerStyle")}</Text>
          <View class="flex-row flex-wrap gap-2">
            {ASSISTANT_STYLE_TRAIT_OPTIONS.map(({ id }) => {
              const selected = () => fields().styleTraits.includes(id);
              return (
                <View testID={`persona-trait-${id}`} role="button" accessibilityLabel={traitLabels[id]()}
                  accessibilityState={{ selected: selected(), disabled: busy() }}
                  onPress={() => toggleTrait(id)} style={{ cursor: "pointer" }}
                  class={`rounded-full border px-3 py-1 active:opacity-80
                    ${selected() ? "border-sip-dot/60 bg-sip-dot/[0.08]" : "border-border bg-background hover:bg-accent/50"}`}>
                  <Text class={`text-[11.5px] ${selected() ? "font-medium " + SIP_ACCENT.text : "text-foreground/80"}`}>
                    {traitLabels[id]()}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>
        <View class="gap-1.5">
          <View class="flex-row items-center justify-between gap-2 min-h-[24px]">
            <View class="flex-1 min-w-0 flex-row flex-wrap items-center gap-1.5">
              <Text class="text-[12px] font-medium text-foreground">{t("assistant.partnerTone")}</Text>
              <If when={customized()}>
                <View testID="persona-customized-badge" class="rounded-md bg-sip-dot/10 px-1.5 py-0.5">
                  <Text class={`text-[10px] font-medium ${SIP_ACCENT.text}`}>{t("assistant.partnerCustom")}</Text>
                </View>
              </If>
            </View>
            <If when={customized()}>
              <SipButton testID="persona-style-reset-btn" label={() => t("assistant.partnerStyleReset")}
                icon={RotateCcw} size="xs" variant="ghost" disabled={busy}
                onPress={() => edit({ replyLength: "balanced", styleTraits: [], customPrompt: defaultPrompt() })} />
            </If>
          </View>
          <Input testID="persona-prompt-input" multiline readonly={busy()}
            accessibilityLabel={t("assistant.partnerTone")} value={fields().customPrompt}
            onChange={e => edit({ customPrompt: limitPersonaText(e.value, MAX_PROMPT_CHARS) })}
            placeholder={defaultPrompt()} style={{ height: 92 }}
            class="w-full min-w-0 rounded-xl border border-border bg-background px-3 py-2 text-[12.5px] leading-[19px] text-foreground" />
          <View class="flex-row items-start gap-2">
            <Text class="flex-1 min-w-0 text-[11px] leading-[16px] text-muted-foreground">{t("assistant.partnerStyleHelp")}</Text>
            <Text class="text-[11px] text-muted-foreground" style={{ flexShrink: 0 }}>
              {Array.from(fields().customPrompt).length}/{MAX_PROMPT_CHARS}
            </Text>
          </View>
        </View>
      </Scroll>
    </SipDialog>
  );
}
