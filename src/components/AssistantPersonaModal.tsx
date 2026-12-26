/**
 * [INPUT]: AssistantPersonaPicker 提供 3 位默认助理 + 自定义助理 +「新建助理」入口。PersonaModelPicker 提供「跟随全局默认」及模型/Agent 选择。assistant 管理创建、删除、切换、保存与本地头像上传。assistantPersonas 提供内置 9 头像库与 6 套创建模板。
 * [OUTPUT]: 管理页支持编辑名字、内置 9 头像快选/本地换图、默认模型、回复篇幅、表达倾向、语气与删除自定义助理。创建页支持零打字点选模板、快选头像、设定默认模型并一键创建启用。关闭弹窗且最终助理发生变化时触发一次本机接班问候。
 * [POS]: 学习助理与侧栏共用对话框。阅读记忆由偏好页独立编辑。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, effect, Image, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  activeAssistantPersona,
  assistantAvatarPicking,
  assistantConfig,
  assistantPersonaModalOpen,
  assistantPresets,
  assistantTemplates,
  createCustomAssistantPersona,
  deleteCustomAssistantPersona,
  pickLocalAssistantAvatar,
  resetLocalAssistantAvatar,
  switchAssistantPersona,
  triggerAssistantHandover,
  updateAssistantConfig,
  uploadLocalAssistantAvatarFile,
} from "../store/assistant";
import type { AssistantPreset, AssistantReplyLength, AssistantStyleTraitId } from "../types";
import {
  ASSISTANT_AVATAR_GALLERY,
  ASSISTANT_REPLY_LENGTH_OPTIONS,
  ASSISTANT_STYLE_TRAIT_OPTIONS,
  findAssistantPreset,
  findAssistantTemplate,
  isCustomPersona,
  isPersonaStyleCustomized,
  normalizeReplyLength,
  resolveAssistantAvatarSource,
} from "../utils/assistantPersonas";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import {
  AssistantPersonaPicker,
  limitPersonaText,
  personaSpecialtyLabel,
} from "./AssistantPersonaPicker";
import { PersonaModelPicker } from "./ChatModelPicker";
import { ArrowLeft, Check, ChevronDown, ChevronUp, FolderOpen, Ico, RotateCcw, Trash2 } from "./Icons";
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
  avatar: string;
  replyLength: AssistantReplyLength;
  styleTraits: AssistantStyleTraitId[];
  customPrompt: string;
  providerId: string;
  model: string;
}

interface CreateDraft {
  templateId: string;
  name: string;
  avatar: string;
  tag: string;
  customPrompt: string;
  replyLength: AssistantReplyLength;
  styleTraits: AssistantStyleTraitId[];
  providerId: string;
  model: string;
}

function buildCreateDraftFromTemplate(tpl: AssistantPreset): CreateDraft {
  return {
    templateId: tpl.id,
    name: tpl.defaultName,
    avatar: tpl.avatar,
    tag: tpl.tag,
    customPrompt: tpl.defaultPrompt?.trim() || "",
    replyLength: "balanced",
    styleTraits: [],
    providerId: "",
    model: "",
  };
}

export function AssistantPersonaModal() {
  const mode = signal<"manage" | "create">("manage");
  const activeId = () => assistantConfig().activePersonaId;
  let personaOnOpen: { id: string; name: string } | null = null;
  effect(() => {
    const isOpen = assistantPersonaModalOpen();
    if (isOpen) {
      if (!personaOnOpen) {
        const current = activeAssistantPersona();
        personaOnOpen = { id: current.id, name: current.name };
      }
      return;
    }
    personaOnOpen = null;
  });
  const activeCustom = computed(() =>
    assistantConfig().customPersonas?.find((c) => c.id === activeId())
  );
  const preset = computed(() => {
    const custom = activeCustom();
    if (custom) {
      return findAssistantTemplate(custom.templateId) ?? findAssistantPreset(activeId());
    }
    return assistantPresets().find((p) => p.id === activeId()) ?? findAssistantPreset(activeId());
  });
  const defaultPrompt = () =>
    preset().defaultPrompt?.trim() || findAssistantPreset(activeId()).defaultPrompt?.trim() || "";
  const defaultAvatar = () => preset().avatar || "preset:shiba-editor";
  const defaultName = () => preset().defaultName;

  const saved = computed<PersonaDraft>(() => {
    const custom = activeCustom();
    if (custom) {
      return {
        id: custom.id,
        name: custom.name?.trim() || defaultName(),
        avatar: custom.avatar?.trim() || defaultAvatar(),
        replyLength: normalizeReplyLength(custom.replyLength),
        styleTraits: custom.styleTraits ?? [],
        customPrompt: custom.customPrompt?.trim() || defaultPrompt(),
        providerId: custom.providerId?.trim() || "",
        model: custom.model?.trim() || "",
      };
    }
    const ov = assistantConfig().personas?.[activeId()];
    return {
      id: activeId(),
      name: ov?.name?.trim() || defaultName(),
      avatar: ov?.avatar?.trim() || defaultAvatar(),
      replyLength: normalizeReplyLength(ov?.replyLength),
      styleTraits: ov?.styleTraits ?? [],
      customPrompt: ov?.customPrompt?.trim() || defaultPrompt(),
      providerId: ov?.providerId?.trim() || "",
      model: ov?.model?.trim() || "",
    };
  });

  // 换头像也会刷新配置。只有切换助理或保存成功，才释放对应的编辑内容。
  const draft = signal<PersonaDraft | null>(null);
  const fields = () => (draft()?.id === activeId() ? draft()! : saved());
  const dirty = computed(() => {
    const value = fields();
    const old = saved();
    return (
      (value.name.trim() || defaultName()) !== old.name ||
      (value.avatar.trim() || defaultAvatar()) !== old.avatar ||
      (value.customPrompt.trim() || defaultPrompt()) !== old.customPrompt ||
      value.replyLength !== old.replyLength ||
      value.providerId.trim() !== old.providerId ||
      value.model.trim() !== old.model ||
      value.styleTraits.length !== old.styleTraits.length ||
      value.styleTraits.some((id) => !old.styleTraits.includes(id))
    );
  });
  const customized = () => isPersonaStyleCustomized(fields(), defaultPrompt());
  const hasCustomAvatar = () => Boolean(fields().avatar.trim() && fields().avatar.trim() !== defaultAvatar());
  const canDeleteActive = () => isCustomPersona(assistantConfig(), activeId());

  const createDraft = signal<CreateDraft>(
    buildCreateDraftFromTemplate(assistantTemplates()[0] ?? findAssistantPreset("fox-host"))
  );
  const createAdvancedOpen = signal(false);
  const confirmingDelete = signal(false);
  const deleting = signal(false);

  const width = signal(640);
  const compact = () => width() < 490;
  const saving = signal(false);
  const creating = signal(false);
  const resetting = signal(false);
  const busy = () => saving() || creating() || resetting() || deleting() || assistantAvatarPicking();
  const savedFlash = signal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clearFlash() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    savedFlash.set(false);
  }
  cleanup(() => {
    if (timer !== undefined) clearTimeout(timer);
  });

  function edit(patch: Partial<Omit<PersonaDraft, "id">>) {
    if (busy()) return;
    clearFlash();
    draft.set({ ...fields(), ...patch });
  }

  function toggleTrait(id: AssistantStyleTraitId) {
    const list = fields().styleTraits;
    edit({ styleTraits: list.includes(id) ? list.filter((key) => key !== id) : [...list, id] });
  }

  function openCreateMode() {
    confirmingDelete.set(false);
    clearFlash();
    const templates = assistantTemplates();
    const used = new Set((assistantConfig().customPersonas ?? []).map((c) => c.templateId).filter(Boolean));
    const firstUnused = templates.find((tpl) => !used.has(tpl.id)) ?? templates[0] ?? findAssistantPreset("fox-host");
    createDraft.set(buildCreateDraftFromTemplate(firstUnused));
    createAdvancedOpen.set(false);
    mode.set("create");
  }

  function applyTemplate(tpl: AssistantPreset) {
    if (busy()) return;
    const prev = createDraft();
    createDraft.set({
      ...buildCreateDraftFromTemplate(tpl),
      providerId: prev.providerId,
      model: prev.model,
    });
  }

  function editCreate(patch: Partial<CreateDraft>) {
    if (busy()) return;
    createDraft.set({ ...createDraft(), ...patch });
  }

  function toggleCreateTrait(id: AssistantStyleTraitId) {
    const list = createDraft().styleTraits;
    editCreate({
      styleTraits: list.includes(id) ? list.filter((key) => key !== id) : [...list, id],
    });
  }

  function close() {
    const prev = personaOnOpen;
    personaOnOpen = null;
    assistantPersonaModalOpen.set(false);
    clearFlash();
    draft.set(null);
    confirmingDelete.set(false);
    createAdvancedOpen.set(false);
    mode.set("manage");
    if (prev && assistantConfig().onboarded) {
      const next = activeAssistantPersona();
      if (next.id !== prev.id) {
        triggerAssistantHandover({
          previousPersonaId: prev.id,
          previousPersonaName: prev.name,
        });
      }
    }
  }

  async function commit(action: "save" | "done" | "switch" | "create", nextId?: string) {
    if (busy() || (action === "switch" && nextId === activeId() && assistantConfig().onboarded)) return;
    saving.set(true);
    clearFlash();
    confirmingDelete.set(false);
    try {
      if (dirty()) {
        const value = fields();
        const name = value.name.trim();
        const avatar = value.avatar.trim();
        const prompt = value.customPrompt.trim();
        const ok = await updateAssistantConfig({
          onboarded: true,
          personaOverride: {
            id: value.id,
            name: name === defaultName() ? "" : name,
            avatar: avatar === defaultAvatar() ? "" : avatar,
            replyLength: value.replyLength,
            styleTraits: value.styleTraits,
            customPrompt: prompt === defaultPrompt() ? "" : prompt,
            providerId: value.providerId.trim(),
            model: value.providerId.trim() ? value.model.trim() : "",
          },
        });
        if (!ok) return;
      }
      draft.set(null);
      if (action === "done") close();
      else if (action === "create") openCreateMode();
      else if (nextId) await switchAssistantPersona(nextId);
      else {
        savedFlash.set(true);
        timer = setTimeout(clearFlash, 1800);
      }
    } finally {
      saving.set(false);
    }
  }

  async function submitCreate() {
    if (busy()) return;
    creating.set(true);
    try {
      const value = createDraft();
      const ok = await createCustomAssistantPersona({
        templateId: value.templateId,
        name: value.name.trim() || undefined,
        avatar: value.avatar.trim() || undefined,
        tag: value.tag.trim() || undefined,
        customPrompt: value.customPrompt.trim() || undefined,
        replyLength: value.replyLength,
        styleTraits: value.styleTraits,
        providerId: value.providerId.trim(),
        model: value.providerId.trim() ? value.model.trim() : "",
      });
      if (ok) {
        draft.set(null);
        createAdvancedOpen.set(false);
        mode.set("manage");
      }
    } finally {
      creating.set(false);
    }
  }

  async function pickCreateAvatar() {
    if (busy()) return;
    const url = await uploadLocalAssistantAvatarFile();
    if (url) editCreate({ avatar: url });
  }

  async function confirmDelete() {
    if (busy() || !canDeleteActive()) return;
    deleting.set(true);
    try {
      const ok = await deleteCustomAssistantPersona(activeId());
      if (ok) {
        draft.set(null);
        confirmingDelete.set(false);
      }
    } finally {
      deleting.set(false);
    }
  }

  async function resetAvatar() {
    if (busy()) return;
    resetting.set(true);
    try {
      edit({ avatar: defaultAvatar() });
      await resetLocalAssistantAvatar(activeId());
    } finally {
      resetting.set(false);
    }
  }

  const templateRows = computed(() => {
    const all = assistantTemplates();
    const size = compact() ? 2 : 3;
    const groups: AssistantPreset[][] = [];
    for (let i = 0; i < all.length; i += size) groups.push(all.slice(i, i + size));
    return groups;
  });

  function avatarGallery(currentAvatar: () => string, onPick: (key: string) => void, prefix: string) {
    return (
      <View class="flex-row items-center flex-wrap gap-1.5">
        {ASSISTANT_AVATAR_GALLERY.map((item) => {
          const active = () => currentAvatar() === item.key;
          return (
            <View
              testID={`${prefix}${item.id}`}
              role="button"
              accessibilityLabel={item.label}
              accessibilityState={{ selected: active(), disabled: busy() }}
              onPress={() => onPick(item.key)}
              style={{ cursor: "pointer", width: 32, height: 32, flexShrink: 0 }}
              class={`rounded-full overflow-hidden border-2 p-[1px] active:opacity-75 ${
                active() ? "border-sip-dot bg-sip-dot/10" : "border-transparent hover:border-border"
              }`}
            >
              <View class="w-full h-full rounded-full overflow-hidden bg-muted">
                <Image
                  src={resolveAssistantAvatarSource(item.key)}
                  style={{ width: 26, height: 26 }}
                  class="object-cover"
                />
              </View>
            </View>
          );
        })}
      </View>
    );
  }

  return (
    <SipDialog
      open={assistantPersonaModalOpen}
      onClose={close}
      closeDisabled={busy}
      autoFocus={false}
      title={() =>
        mode() === "create" ? t("assistant.partnerCreateTitle") : t("assistant.partnerEdit")
      }
      subtitle={() => t("assistant.partnerShared")}
      closeLabel={t("assistant.partnerDismiss")}
      width={660}
      height={710}
      maxHeight="90%"
      bodyClass="flex-1 min-h-0"
      footerLeft={
        <If
          when={mode() === "create"}
          else={
            <If
              when={canDeleteActive()}
              else={
                <If when={!compact()}>
                  <View style={{ maxWidth: 222 }}>
                    <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                      {t("assistant.partnerOnDuty", { name: activeAssistantPersona().name })}
                    </Text>
                  </View>
                </If>
              }
            >
              <If
                when={confirmingDelete()}
                else={
                  <SipButton
                    testID="persona-delete-btn"
                    label={() => t("assistant.partnerDelete")}
                    icon={Trash2}
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onPress={() => confirmingDelete.set(true)}
                  />
                }
              >
                <View class="flex-row items-center gap-1.5 flex-wrap">
                  <SipButton
                    testID="persona-delete-confirm-btn"
                    label={() => t("assistant.partnerDeleteConfirm")}
                    size="sm"
                    variant="danger"
                    loading={deleting}
                    disabled={saving}
                    onPress={() => void confirmDelete()}
                  />
                  <SipButton
                    testID="persona-delete-cancel-btn"
                    label={() => t("assistant.partnerCreateCancel")}
                    size="sm"
                    variant="ghost"
                    disabled={deleting}
                    onPress={() => confirmingDelete.set(false)}
                  />
                </View>
              </If>
            </If>
          }
        >
          <SipButton
            testID="persona-create-cancel-btn"
            label={() => t("assistant.partnerCreateCancel")}
            size="sm"
            variant="ghost"
            disabled={busy}
            onPress={() => mode.set("manage")}
          />
        </If>
      }
      footerRight={
        <If
          when={mode() === "create"}
          else={
            <View class="flex-row items-center gap-2">
              <SipButton
                testID="persona-save-btn"
                label={() => t("assistant.partnerSave")}
                loadingLabel={t("assistant.partnerSaving")}
                doneLabel={t("assistant.partnerSaved")}
                size="sm"
                variant={() => (dirty() ? "primary" : "secondary")}
                loading={saving}
                done={savedFlash}
                disabled={() => !dirty() || busy()}
                onPress={() => void commit("save")}
              />
              <SipButton
                testID="persona-done-btn"
                label={() => t("assistant.partnerDone")}
                size="sm"
                variant="secondary"
                disabled={busy}
                onPress={() => void commit("done")}
              />
            </View>
          }
        >
          <SipButton
            testID="persona-create-confirm-btn"
            label={() => t("assistant.partnerCreateConfirm")}
            loadingLabel={t("assistant.partnerCreating")}
            size="sm"
            variant="primary"
            loading={creating}
            disabled={busy}
            onPress={() => void submitCreate()}
          />
        </If>
      }
    >
      <Scroll
        testID="persona-scroll"
        smoothWheel
        class="flex-1 min-h-0"
        onLayout={(e) => width.set(e.bounds.size.width)}
        contentClass={compact() ? "px-3 py-3 gap-3" : "px-5 py-4 gap-4"}
      >
        <If
          when={mode() === "create"}
          else={
            <>
              <AssistantPersonaPicker
                selected={activeId}
                disabled={busy}
                onSelect={(id) => void commit("switch", id)}
                onCreatePress={() => void commit("create")}
              />

              <View class="pt-3 border-t border-border gap-2.5">
                <View class="flex-row items-center gap-3">
                  <View
                    class="rounded-full overflow-hidden border border-border/80 bg-muted"
                    style={{ width: 46, height: 46, flexShrink: 0 }}
                  >
                    <Image
                      src={resolveAssistantAvatarSource(fields().avatar)}
                      style={{ width: 46, height: 46 }}
                      class="object-cover"
                    />
                  </View>
                  <View class={`flex-1 min-w-0 gap-2 ${compact() ? "" : "flex-row items-center"}`}>
                    <Input
                      testID="persona-name-input"
                      accessibilityLabel={t("assistant.namePartner")}
                      value={fields().name}
                      onChange={(e) => edit({ name: limitPersonaText(e.value, 16) })}
                      placeholder={defaultName()}
                      selectTextOnFocus
                      readonly={busy()}
                      class={`${compact() ? "w-full" : "flex-1 min-w-0"} h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground`}
                    />
                    <View class="flex-row items-center flex-wrap gap-1.5">
                      <SipButton
                        testID="persona-avatar-pick-btn"
                        label={() => t("assistant.pickLocalAvatar")}
                        loadingLabel={t("assistant.partnerAvatarPicking")}
                        size="sm"
                        icon={FolderOpen}
                        variant="secondary"
                        loading={assistantAvatarPicking}
                        disabled={() => saving() || resetting() || deleting()}
                        onPress={() => void pickLocalAssistantAvatar(activeId())}
                      />
                      <If when={hasCustomAvatar()}>
                        <SipButton
                          testID="persona-avatar-reset-btn"
                          label={() => t("assistant.partnerAvatarReset")}
                          size="sm"
                          variant="ghost"
                          loading={resetting}
                          disabled={busy}
                          onPress={() => void resetAvatar()}
                        />
                      </If>
                    </View>
                  </View>
                </View>

                <View class="flex-row items-center gap-2.5">
                  <Text class="text-[11.5px] text-muted-foreground" style={{ flexShrink: 0 }}>
                    {t("assistant.partnerAvatarGallery")}
                  </Text>
                  {avatarGallery(
                    () => fields().avatar,
                    (key) => edit({ avatar: key }),
                    "persona-avatar-preset-",
                  )}
                </View>
              </View>

              <View class="gap-1.5">
                <Text class="text-[12px] font-medium text-foreground">
                  {t("assistant.partnerModel")}
                </Text>
                <PersonaModelPicker
                  testID="persona-model-picker"
                  providerId={() => fields().providerId}
                  model={() => fields().model}
                  disabled={busy}
                  onChange={(providerId, model) => edit({ providerId, model })}
                />
              </View>

              <View class="gap-1.5">
                <Text class="text-[12px] font-medium text-foreground">
                  {t("assistant.partnerLength")}
                </Text>
                <View class="flex-row items-center gap-2">
                  {ASSISTANT_REPLY_LENGTH_OPTIONS.map(({ id }) => {
                    const selected = () => fields().replyLength === id;
                    return (
                      <View
                        testID={`persona-length-${id}`}
                        role="button"
                        accessibilityLabel={lengthLabels[id]()}
                        accessibilityState={{ selected: selected(), disabled: busy() }}
                        onPress={() => edit({ replyLength: id })}
                        style={{ cursor: "pointer" }}
                        class={`flex-1 min-w-0 rounded-lg border px-1 py-1.5 items-center justify-center active:opacity-80
                          ${selected() ? "border-sip-dot/60 bg-sip-dot/[0.08]" : "border-border bg-background hover:bg-accent/50"}`}
                      >
                        <Text
                          class={`text-[12px] text-center ${selected() ? "font-medium " + SIP_ACCENT.text : "text-foreground/80"}`}
                        >
                          {lengthLabels[id]()}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              </View>

              <View class="gap-1.5">
                <Text class="text-[12px] font-medium text-foreground">
                  {t("assistant.partnerStyle")}
                </Text>
                <View class="flex-row flex-wrap gap-2">
                  {ASSISTANT_STYLE_TRAIT_OPTIONS.map(({ id }) => {
                    const selected = () => fields().styleTraits.includes(id);
                    return (
                      <View
                        testID={`persona-trait-${id}`}
                        role="button"
                        accessibilityLabel={traitLabels[id]()}
                        accessibilityState={{ selected: selected(), disabled: busy() }}
                        onPress={() => toggleTrait(id)}
                        style={{ cursor: "pointer" }}
                        class={`rounded-full border px-3 py-1 active:opacity-80
                          ${selected() ? "border-sip-dot/60 bg-sip-dot/[0.08]" : "border-border bg-background hover:bg-accent/50"}`}
                      >
                        <Text
                          class={`text-[11.5px] ${selected() ? "font-medium " + SIP_ACCENT.text : "text-foreground/80"}`}
                        >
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
                    <Text class="text-[12px] font-medium text-foreground">
                      {t("assistant.partnerTone")}
                    </Text>
                    <If when={customized()}>
                      <View
                        testID="persona-customized-badge"
                        class="rounded-md bg-sip-dot/10 px-1.5 py-0.5"
                      >
                        <Text class={`text-[10px] font-medium ${SIP_ACCENT.text}`}>
                          {t("assistant.partnerCustom")}
                        </Text>
                      </View>
                    </If>
                  </View>
                  <If when={customized()}>
                    <SipButton
                      testID="persona-style-reset-btn"
                      label={() => t("assistant.partnerStyleReset")}
                      icon={RotateCcw}
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onPress={() =>
                        edit({
                          replyLength: "balanced",
                          styleTraits: [],
                          customPrompt: defaultPrompt(),
                        })
                      }
                    />
                  </If>
                </View>
                <Input
                  testID="persona-prompt-input"
                  multiline
                  readonly={busy()}
                  accessibilityLabel={t("assistant.partnerTone")}
                  value={fields().customPrompt}
                  onChange={(e) => edit({ customPrompt: limitPersonaText(e.value, MAX_PROMPT_CHARS) })}
                  placeholder={defaultPrompt()}
                  style={{ height: 90 }}
                  class="w-full min-w-0 rounded-xl border border-border bg-background px-3 py-2 text-[12.5px] leading-[19px] text-foreground"
                />
                <View class="flex-row items-start gap-2">
                  <Text class="flex-1 min-w-0 text-[11px] leading-[16px] text-muted-foreground">
                    {t("assistant.partnerStyleHelp")}
                  </Text>
                  <Text class="text-[11px] text-muted-foreground" style={{ flexShrink: 0 }}>
                    {Array.from(fields().customPrompt).length}/{MAX_PROMPT_CHARS}
                  </Text>
                </View>
              </View>
            </>
          }
        >
          <>
            <View class="flex-row items-center gap-2">
              <SipButton
                testID="persona-create-back-btn"
                label={() => t("assistant.partnerCreateBack")}
                icon={ArrowLeft}
                size="xs"
                variant="ghost"
                disabled={busy}
                onPress={() => mode.set("manage")}
              />
            </View>

            <View class="gap-2">
              {templateRows().map((row) => (
                <View class={compact() ? "flex-row gap-2" : "flex-row gap-2.5"}>
                  {row.map((tpl) => {
                    const selected = () => createDraft().templateId === tpl.id;
                    const tag = () => personaSpecialtyLabel(tpl.id, tpl.tag);
                    return (
                      <View
                        testID={`persona-template-${tpl.id}`}
                        role="button"
                        accessibilityLabel={tpl.defaultName + " · " + tag()}
                        accessibilityState={{ selected: selected(), disabled: busy() }}
                        onPress={() => applyTemplate(tpl)}
                        style={{ cursor: "pointer" }}
                        class={`relative flex-1 min-w-0 rounded-xl border items-center gap-1.5 py-2.5 px-2 active:opacity-75
                          ${selected() ? "border-sip-dot/60 bg-sip-dot/[0.06]" : "border-border bg-background hover:bg-accent/50"}`}
                      >
                        <View
                          class="rounded-full bg-sip-dot/15 items-center justify-center"
                          style={{
                            position: "absolute",
                            top: 5,
                            right: 5,
                            width: 15,
                            height: 15,
                            opacity: selected() ? 1 : 0,
                          }}
                        >
                          <Ico icon={Check} size={10.5} class={SIP_ACCENT.text} />
                        </View>
                        <View
                          class="rounded-full overflow-hidden border border-border/70 bg-muted"
                          style={{ width: 40, height: 40, flexShrink: 0 }}
                        >
                          <Image
                            src={resolveAssistantAvatarSource(tpl.avatar)}
                            style={{ width: 40, height: 40 }}
                            class="object-cover"
                          />
                        </View>
                        <View class="w-full items-center gap-0.5 min-w-0">
                          <Text class="text-[12.5px] font-semibold text-foreground text-center line-clamp-1">
                            {tpl.defaultName}
                          </Text>
                          <Text class="text-[11px] leading-[15px] text-muted-foreground text-center line-clamp-1">
                            {tag()}
                          </Text>
                        </View>
                      </View>
                    );
                  })}
                  {Array.from({ length: (compact() ? 2 : 3) - row.length }).map(() => (
                    <View class="flex-1 min-w-0" />
                  ))}
                </View>
              ))}
            </View>

            <View class="pt-3 border-t border-border gap-2.5">
              <View class="flex-row items-center gap-2.5 flex-wrap">
                <Text class="text-[12px] font-medium text-foreground" style={{ flexShrink: 0 }}>
                  {t("assistant.partnerAvatarGallery")}
                </Text>
                {avatarGallery(
                  () => createDraft().avatar,
                  (key) => editCreate({ avatar: key }),
                  "persona-create-avatar-",
                )}
                <SipButton
                  testID="persona-create-avatar-pick-btn"
                  label={() => t("assistant.pickLocalAvatar")}
                  loadingLabel={t("assistant.partnerAvatarPicking")}
                  size="xs"
                  icon={FolderOpen}
                  variant="secondary"
                  loading={assistantAvatarPicking}
                  disabled={creating}
                  onPress={() => void pickCreateAvatar()}
                />
              </View>

              <View class="flex-row items-center gap-3">
                <View
                  class="rounded-full overflow-hidden border border-border/80 bg-muted"
                  style={{ width: 40, height: 40, flexShrink: 0 }}
                >
                  <Image
                    src={resolveAssistantAvatarSource(createDraft().avatar)}
                    style={{ width: 40, height: 40 }}
                    class="object-cover"
                  />
                </View>
                <Input
                  testID="persona-create-name-input"
                  accessibilityLabel={t("assistant.namePartner")}
                  value={createDraft().name}
                  onChange={(e) => editCreate({ name: limitPersonaText(e.value, 16) })}
                  placeholder={findAssistantTemplate(createDraft().templateId)?.defaultName || t("assistant.namePartner")}
                  selectTextOnFocus
                  readonly={busy()}
                  class="flex-1 min-w-0 h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground"
                />
              </View>
            </View>

            <View class="gap-1.5">
              <Text class="text-[12px] font-medium text-foreground">
                {t("assistant.partnerModel")}
              </Text>
              <PersonaModelPicker
                testID="persona-create-model-picker"
                providerId={() => createDraft().providerId}
                model={() => createDraft().model}
                disabled={busy}
                onChange={(providerId, model) => editCreate({ providerId, model })}
              />
            </View>

            <View class="pt-1 border-t border-border/60 gap-2.5">
              <View
                testID="persona-create-advanced-toggle"
                role="button"
                accessibilityState={{ expanded: createAdvancedOpen() }}
                onPress={() => createAdvancedOpen.update((v) => !v)}
                style={{ cursor: "pointer" }}
                class="flex-row items-center justify-between py-1.5 rounded-md px-1 hover:bg-accent/50 active:opacity-75"
              >
                <Text class="text-[12px] font-medium text-muted-foreground">
                  {t("assistant.partnerCreateAdvanced")}
                </Text>
                <Ico
                  icon={createAdvancedOpen() ? ChevronUp : ChevronDown}
                  size={13}
                  class="text-muted-foreground"
                />
              </View>

              <If when={createAdvancedOpen()}>
                <View class="gap-3">
                  <View class="flex-row items-center gap-2">
                    {ASSISTANT_REPLY_LENGTH_OPTIONS.map(({ id }) => {
                      const selected = () => createDraft().replyLength === id;
                      return (
                        <View
                          testID={`persona-create-length-${id}`}
                          role="button"
                          accessibilityState={{ selected: selected(), disabled: busy() }}
                          onPress={() => editCreate({ replyLength: id })}
                          style={{ cursor: "pointer" }}
                          class={`flex-1 min-w-0 rounded-lg border px-1 py-1.5 items-center justify-center active:opacity-80
                            ${selected() ? "border-sip-dot/60 bg-sip-dot/[0.08]" : "border-border bg-background hover:bg-accent/50"}`}
                        >
                          <Text
                            class={`text-[12px] text-center ${selected() ? "font-medium " + SIP_ACCENT.text : "text-foreground/80"}`}
                          >
                            {lengthLabels[id]()}
                          </Text>
                        </View>
                      );
                    })}
                  </View>

                  <View class="flex-row flex-wrap gap-2">
                    {ASSISTANT_STYLE_TRAIT_OPTIONS.map(({ id }) => {
                      const selected = () => createDraft().styleTraits.includes(id);
                      return (
                        <View
                          testID={`persona-create-trait-${id}`}
                          role="button"
                          accessibilityState={{ selected: selected(), disabled: busy() }}
                          onPress={() => toggleCreateTrait(id)}
                          style={{ cursor: "pointer" }}
                          class={`rounded-full border px-3 py-1 active:opacity-80
                            ${selected() ? "border-sip-dot/60 bg-sip-dot/[0.08]" : "border-border bg-background hover:bg-accent/50"}`}
                        >
                          <Text
                            class={`text-[11.5px] ${selected() ? "font-medium " + SIP_ACCENT.text : "text-foreground/80"}`}
                          >
                            {traitLabels[id]()}
                          </Text>
                        </View>
                      );
                    })}
                  </View>

                  <Input
                    testID="persona-create-prompt-input"
                    multiline
                    readonly={busy()}
                    accessibilityLabel={t("assistant.partnerTone")}
                    value={createDraft().customPrompt}
                    onChange={(e) =>
                      editCreate({ customPrompt: limitPersonaText(e.value, MAX_PROMPT_CHARS) })
                    }
                    style={{ height: 82 }}
                    class="w-full min-w-0 rounded-xl border border-border bg-background px-3 py-2 text-[12.5px] leading-[19px] text-foreground"
                  />
                </View>
              </If>
            </View>
          </>
        </If>
      </Scroll>
    </SipDialog>
  );
}
