/**
 * [INPUT]: Popup/popupAnchor for root-level popover, MagpieModelPickerPanel & isNamedFreeModel from MagpieModelPicker, BrandIcon/inferBrandId from BrandIcon, normalizeModelId from ProviderModelCatalog, splitModelId from SettingsPrimitives, nsh primitives, appStore, assistant store, i18n, Icons
 * [OUTPUT]: 窄栏收起模型名称。保留模型选择和完整名称提示。exports ChatModelPicker（在学习助理页自动按助理默认模型或临时覆盖解析）and PersonaModelPicker（支持“跟随全局默认”的助理默认模型选择器）
 * [POS]: Embedded directly inside ArticleReader, MediaCompanionPanel, and BookReaderInspector AI Q&A composers
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import {
  activeChannel,
  activeChatModel,
  activeChatProviderId,
  agentsScanning,
  escapeDismissTick,
  localAgents,
  notify,
  openSettingsPage,
  scanLocalAgents,
  switchChatModel,
  unifiedSettings,
} from "../store/appStore";
import {
  activeAssistantPersona,
  resolvedAssistantModel,
  setAssistantSessionModel,
} from "../store/assistant";
import { t } from "../utils/i18n";
import { BrandIcon, inferBrandId, resolveProviderEfforts } from "./BrandIcon";
import { Check, ChevronsUpDown, Cpu, Ico, RefreshCw, Settings } from "./Icons";
import {
  isNamedFreeModel,
  MagpieEffortPicker,
  MagpieModelPickerPanel,
  type MagpiePickerOption,
} from "./MagpieModelPicker";
import { SipTooltip } from "./SipTooltip";
import { Popup, popupAnchor } from "./Popup";
import { normalizeModelId } from "./ProviderModelCatalog";
import { splitModelId } from "./SettingsPrimitives";

function shortModelName(m: string): string {
  const parts = m.split("/");
  return parts[parts.length - 1] || m;
}

function formatProviderModelLabel(pid: string, mdl: string): string {
  if (pid.startsWith("cli-")) {
    const ag = localAgents().find((a) => a.id === pid);
    const name = ag?.name || pid.replace(/^cli-/, "");
    return mdl ? `${shortModelName(mdl)}` : `${name}（默认）`;
  }
  const prov = unifiedSettings()?.providers.find((p) => p.id === pid);
  const name = prov?.name || pid;
  const finalModel = mdl || prov?.model || "";
  return finalModel ? shortModelName(finalModel) : name;
}

function useChatModelPickerOptions(extraProviderId?: () => string) {
  const readyProviders = computed(() => {
    const all = unifiedSettings()?.providers ?? [];
    const cur = extraProviderId?.() ?? "";
    return all.filter((p) => p.hasKey || !p.needsKey || (cur && p.id === cur));
  });

  function agentModelsFor(agId: string): string[] {
    const provs =
      (unifiedSettings()?.subcast?.providers as Record<string, Record<string, unknown>> | undefined) ??
      {};
    const saved = provs[agId];
    const list = Array.isArray(saved?.models)
      ? (saved.models as unknown[]).filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
    return Array.from(new Set(list));
  }

  function providerModelsFor(p: { id: string; model: string; models: string[] }): string[] {
    const combined = [p.model, ...p.models]
      .map((x) => normalizeModelId(p.id, x || ""))
      .filter(Boolean);
    const unique = Array.from(new Set(combined));
    return unique.length > 0 ? unique : [""];
  }

  const pickerOptions = computed<MagpiePickerOption[]>(() => {
    const opts: MagpiePickerOption[] = [];
    for (const ag of localAgents()) {
      const agBrand = inferBrandId(ag.id, "", true);
      opts.push({
        id: `${ag.id}::`,
        providerId: ag.id,
        model: "",
        label: `${ag.name}（自带默认）`,
        note: "本机 Agent · 复用订阅",
        group: ag.name,
        groupIconBrand: agBrand,
        iconBrand: agBrand,
        isAgent: true,
      });
      for (const mdl of agentModelsFor(ag.id)) {
        const parts = splitModelId(mdl);
        opts.push({
          id: `${ag.id}::${mdl}`,
          providerId: ag.id,
          model: mdl,
          label: parts.shortName,
          note: parts.namespace ? `${parts.namespace} · via ${ag.name}` : `via ${ag.name}`,
          group: ag.name,
          groupIconBrand: agBrand,
          iconBrand: inferBrandId(ag.id, mdl, false),
          isFree: isNamedFreeModel(mdl, parts.shortName),
          isAgent: true,
        });
      }
    }
    for (const p of readyProviders()) {
      const provBrand = inferBrandId(p.id, "", true);
      const shortProvName = p.name.replace(/（.*?）/g, "").trim() || p.name;
      for (const mdl of providerModelsFor(p)) {
        const parts = splitModelId(mdl);
        opts.push({
          id: `${p.id}::${mdl}`,
          providerId: p.id,
          model: mdl,
          label: mdl ? parts.shortName : shortProvName,
          note: mdl
            ? parts.namespace
              ? `${parts.namespace} · via ${shortProvName}`
              : shortProvName
            : p.needsKey
              ? "API 接口"
              : "免密钥",
          group: shortProvName,
          groupIconBrand: provBrand,
          iconBrand: inferBrandId(p.id, mdl, false),
          isFree: isNamedFreeModel(mdl, parts.shortName),
          isAgent: false,
        });
      }
    }
    return opts;
  });

  function resolveOptionId(pid: string, rawMdl: string): string {
    if (!pid) return "";
    if (pid.startsWith("cli-")) return `${pid}::${rawMdl}`;
    const prov = readyProviders().find((p) => p.id === pid);
    const normalized = rawMdl
      ? normalizeModelId(pid, rawMdl)
      : prov?.model
        ? normalizeModelId(pid, prov.model)
        : "";
    return `${pid}::${normalized}`;
  }

  return { pickerOptions, resolveOptionId };
}

export function PersonaModelPicker(props: {
  testID?: string;
  providerId: () => string;
  model: () => string;
  disabled?: () => boolean;
  onChange: (providerId: string, model: string) => void;
  above?: boolean;
}) {
  const anchor = popupAnchor();
  const open = signal(false);
  let lastEscTick = escapeDismissTick();

  effect(() => {
    const tick = escapeDismissTick();
    if (tick !== lastEscTick) {
      lastEscTick = tick;
      open.set(false);
    }
  });

  const { pickerOptions, resolveOptionId } = useChatModelPickerOptions(props.providerId);
  const selectedId = computed(() => resolveOptionId(props.providerId(), props.model()));
  const followGlobal = () => !props.providerId().trim();
  const globalLabel = computed(() => {
    const pid = activeChatProviderId();
    return pid ? formatProviderModelLabel(pid, activeChatModel()) : "";
  });
  const triggerLabel = computed(() => {
    const pid = props.providerId().trim();
    if (!pid) {
      const gl = globalLabel();
      return gl
        ? t("assistant.partnerModelFollowGlobalWith", { model: gl })
        : t("assistant.partnerModelFollowGlobal");
    }
    return formatProviderModelLabel(pid, props.model());
  });
  const resolvedBrandModel = computed(() => {
    const pid = props.providerId().trim();
    const mdl = props.model().trim();
    if (mdl) return mdl;
    if (pid.startsWith("cli-")) return "";
    return unifiedSettings()?.providers.find((p) => p.id === pid)?.model || "";
  });

  function close() {
    open.set(false);
  }

  return (
    <View class="relative flex-1 min-w-0">
      <View
        ref={anchor.ref}
        testID={props.testID}
        role="button"
        accessibilityLabel={triggerLabel()}
        accessibilityState={{ expanded: open(), disabled: Boolean(props.disabled?.()) }}
        onPress={() => {
          if (props.disabled?.()) return;
          open.update((v) => !v);
          if (localAgents().length === 0) void scanLocalAgents(true);
        }}
        style={{
          cursor: props.disabled?.() ? "default" : "pointer",
          opacity: props.disabled?.() ? 0.55 : 1,
        }}
        class="h-8 flex-row items-center gap-2 rounded-lg border border-border bg-background hover:bg-accent/50 px-2.5 active:opacity-75"
      >
        <If
          when={!followGlobal()}
          else={<Ico icon={Cpu} size={13.5} class="text-muted-foreground" />}
        >
          <BrandIcon
            providerId={props.providerId()}
            modelId={resolvedBrandModel()}
            size={14}
          />
        </If>
        <Text class="flex-1 min-w-0 line-clamp-1 text-[12px] text-foreground">
          {triggerLabel()}
        </Text>
        <Ico icon={ChevronsUpDown} size={11.5} class="text-muted-foreground" />
      </View>

      <If when={open()}>
        <Popup anchor={anchor} close={close} above={props.above}>
          <View
            class="rounded-xl border border-border bg-card shadow-xl overflow-hidden flex-col"
            style={{ width: 400 }}
          >
            <View
              testID={props.testID ? `${props.testID}-follow-global` : undefined}
              role="button"
              accessibilityState={{ selected: followGlobal() }}
              onPress={() => {
                props.onChange("", "");
                close();
              }}
              style={{ cursor: "pointer" }}
              class={`flex-row items-center gap-2 px-3 py-2 border-b border-border active:opacity-75 ${
                followGlobal() ? "bg-accent/70" : "bg-card hover:bg-accent/40"
              }`}
            >
              <Ico icon={Cpu} size={13.5} class="text-muted-foreground" />
              <Text class="flex-1 min-w-0 line-clamp-1 text-[12px] font-medium text-foreground">
                {globalLabel()
                  ? t("assistant.partnerModelFollowGlobalWith", { model: globalLabel() })
                  : t("assistant.partnerModelFollowGlobal")}
              </Text>
              <If when={followGlobal()}>
                <Ico icon={Check} size={12.5} class="text-foreground" />
              </If>
            </View>
            <MagpieModelPickerPanel
              options={pickerOptions}
              selectedId={selectedId}
              onSelect={(opt) => {
                props.onChange(opt.providerId, opt.model);
                close();
              }}
              placeholder="筛选模型、厂商或本机 Agent…"
              width={400}
              maxHeight={300}
              headerRight={() => (
                <View
                  onPress={() => void scanLocalAgents(false)}
                  role="button"
                  style={{ cursor: "pointer", flexShrink: 0 }}
                  class="flex-row items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-muted active:opacity-75"
                >
                  <Ico icon={RefreshCw} size={10} class="text-muted-foreground" />
                  <Text class="text-[10.5px] text-muted-foreground">
                    {agentsScanning() ? "扫描中…" : "扫描本机"}
                  </Text>
                </View>
              )}
            />
          </View>
        </Popup>
      </If>
    </View>
  );
}

export function ChatModelPicker(props: { compact?: () => boolean }) {
  const openAnchor = popupAnchor();
  const open = signal(false);
  let lastEscTick = escapeDismissTick();

  function closePicker() {
    open.set(false);
  }

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscTick) {
      lastEscTick = t;
      closePicker();
    }
  });

  const inAssistant = () => activeChannel().mode === "assistant";

  const currentProviderId = computed(() => {
    if (inAssistant()) {
      return resolvedAssistantModel().providerId || activeChatProviderId() || "deepseek";
    }
    return activeChatProviderId() || "deepseek";
  });

  const currentRawModel = computed(() => {
    if (inAssistant()) return resolvedAssistantModel().model;
    return activeChatModel();
  });

  const currentResolvedModel = computed(() => {
    const pid = currentProviderId();
    const mdl = currentRawModel();
    if (mdl) return mdl;
    if (pid.startsWith("cli-")) return "";
    const prov = unifiedSettings()?.providers.find((p) => p.id === pid);
    return prov?.model || "";
  });

  const currentLabel = computed(() => formatProviderModelLabel(currentProviderId(), currentRawModel()));

  const { pickerOptions, resolveOptionId } = useChatModelPickerOptions(currentProviderId);

  const selectedOptionId = computed(() => resolveOptionId(currentProviderId(), currentRawModel()));

  const activeEfforts = computed(() => {
    const u = unifiedSettings();
    const sub = (u?.subcast ?? {}) as Record<string, unknown>;
    return resolveProviderEfforts(sub, u?.providers, currentProviderId(), currentResolvedModel());
  });

  const activeEffortValue = computed(() => {
    const u = unifiedSettings();
    const sub = (u?.subcast ?? {}) as Record<string, unknown>;
    const provs = (sub.providers as Record<string, Record<string, unknown>> | undefined) ?? {};
    const saved = provs[currentProviderId()]?.effort;
    if (typeof saved === "string") return saved.trim();
    const provMeta = u?.providers?.find((p) => p.id === currentProviderId());
    return provMeta?.effort?.trim() ?? "";
  });

  async function updateActiveEffort(nextEffort: string) {
    const u = unifiedSettings();
    if (!u) return;
    const pid = currentProviderId();
    const prevProvs = ((u.subcast.providers as Record<string, Record<string, unknown>>) ?? {});
    const prevOne = prevProvs[pid] ?? {};
    const clean = nextEffort.trim();
    try {
      const saved = await sipApi.saveSettings({
        subcast: {
          ...u.subcast,
          providers: {
            ...prevProvs,
            [pid]: {
              ...prevOne,
              id: pid,
              ...(pid.startsWith("cli-") ? { protocol: "cli" } : {}),
              effort: clean,
            },
          },
        },
      });
      unifiedSettings.set(saved);
      notify(clean ? `已将推理强度设为：${clean}` : "已恢复默认推理强度");
    } catch (e) {
      notify(`设置推理强度失败：${String(e)}`, "error");
    }
  }

  async function pick(opt: MagpiePickerOption) {
    closePicker();
    if (inAssistant() && activeAssistantPersona().providerId) {
      setAssistantSessionModel(opt.providerId, opt.model);
      notify(`已临时切换当前助理模型为：${opt.label}`);
      return;
    }
    await switchChatModel(opt.providerId, opt.model);
    notify(`已切换 AI 模型为：${opt.label}`);
  }

  return (
    <View class="flex-row items-center gap-1.5 min-w-0" style={{ flexShrink: 1 }}>
      <View class="relative min-w-0" style={{ flexShrink: 1 }}>
        {/* Magpie-Style Brand-Icon Trigger Pill inside Unified Chat Composer */}
        <View
          ref={openAnchor.ref}
          testID="ai-composer-model" accessibilityLabel={currentLabel()}
          tooltip={<SipTooltip label={currentLabel} />}
          onPress={() => {
            open.update((v) => !v);
            if (localAgents().length === 0) void scanLocalAgents(true);
          }}
          role="button"
          style={{ cursor: "pointer" }}
          class="flex-row items-center gap-1.5 rounded-lg border border-border/70 bg-card/70 hover:bg-accent px-2 py-1 active:opacity-75"
        >
          <BrandIcon
            providerId={currentProviderId()}
            modelId={currentResolvedModel()}
            size={14}
          />
          <If when={!props.compact?.()}>
            <Text class="min-w-0 line-clamp-1 text-[11.5px] font-medium text-foreground max-w-[148px]"
              style={{ flexShrink: 1 }}>{currentLabel()}</Text>
            <Ico icon={ChevronsUpDown} size={11} class="text-muted-foreground" />
          </If>
        </View>

        {/* Upward Floating Magpie Two-Column Model Picker */}
        <If when={open()}>
          <Popup anchor={openAnchor} close={closePicker} above>
            <MagpieModelPickerPanel
              options={pickerOptions}
              selectedId={selectedOptionId}
              onSelect={(opt) => void pick(opt)}
              placeholder="筛选模型、厂商或本机 Agent…"
              width={420}
              maxHeight={396}
              headerRight={() => (
                <View
                  onPress={() => void scanLocalAgents(false)}
                  role="button"
                  style={{ cursor: "pointer", flexShrink: 0 }}
                  class="flex-row items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-muted active:opacity-75"
                >
                  <Ico icon={RefreshCw} size={10} class="text-muted-foreground" />
                  <Text class="text-[10.5px] text-muted-foreground">
                    {agentsScanning() ? "扫描中…" : "扫描本机"}
                  </Text>
                </View>
              )}
              footer={() => (
                <View class="flex-row items-center justify-between px-3 py-2 border-t border-border bg-sidebar">
                  <View
                    onPress={() => {
                      closePicker();
                      openSettingsPage("ai");
                    }}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="flex-row items-center gap-1.5 rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
                  >
                    <Ico icon={Settings} size={11} class="text-muted-foreground" />
                    <Text class="text-[11px] font-medium text-muted-foreground">
                      管理全部 AI 模型、生图引擎与密钥…
                    </Text>
                  </View>
                </View>
              )}
            />
          </Popup>
        </If>
      </View>

      {/* Magpie-Style Adjacent Reasoning Effort Icon-Only Trigger */}
      <If when={activeEfforts().length > 0}>
        <MagpieEffortPicker
          levels={activeEfforts}
          value={activeEffortValue}
          onChange={(lvl) => void updateActiveEffort(lvl)}
          above
          iconOnly
          testIDPrefix="chat-effort-picker"
        />
      </If>
    </View>
  );
}
