/**
 * [INPUT]: SIP_ACCENT 提供品牌橙。SettingsAiAgents 管理本机 CLI Agent 并发与模型档位。SettingsAiScenarios 提供多场景模型分配。normalizeModelId 归一化模型 ID。depends on nsh primitives, Input from "nsh/base", sipApi, appStore, Icons, SipButton, ProviderModelCatalog
 * [OUTPUT]: exports SettingsAiPanel full SubCast-grade AI Models, Cloud/Local Providers, Scenario Routing & Automation preferences panel
 * [POS]: AI section inside the standalone SettingsView
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SIP_ACCENT } from "../utils/tokens";
import { t } from "../utils/i18n";
import { computed, effect, signal, Text, View, type ViewRef } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import {
  localAgents,
  notify,
  settingsAiFocusProvider,
  settingsSubTab,
  sipSettings,
  switchChatModel,
  unifiedSettings,
  updateSipTypography,
} from "../store/appStore";
import {
  Check,
  Cpu,
  ExternalLink,
  Feather,
  Ico,
  ImageIcon,
  SlidersHorizontal,
} from "./Icons";
import { BrandIcon } from "./BrandIcon";
import { MagpieEffortPicker } from "./MagpieModelPicker";
import { normalizeModelId, ProviderModelCatalog } from "./ProviderModelCatalog";
import { SettingsAiAgents } from "./SettingsAiAgents";
import { SettingsAiScenarios } from "./SettingsAiScenarios";
import { SettingsVideoGenCard } from "./SettingsVideoGenCard";
import { SettingsQuickPrompts } from "./SettingsQuickPrompts";
import {
  SettingsSecretField,
  SettingsSegmentedTabs,
  SettingsSwitchRow,
  splitModelId,
} from "./SettingsPrimitives";
import { SipButton } from "./SipButton";
import { getAiMemoryMarkdown, openAiMemoryModal } from "../store/aiMemory";

export function SettingsAiPanel() {
  const selectedProvider = signal("deepseek");
  const apiKeyInput = signal("");
  const editingApiKey = signal(false);
  const customBaseUrl = signal("");
  const customModel = signal("");
  const customEffort = signal("");
  const savingMode = signal<"none" | "save" | "default" | "deepseek">("none");
  const savedDoneMode = signal<"none" | "save" | "default" | "deepseek">("none");
  const testingId = signal<string | null>(null);
  const cloudTestResult = signal<{ ok: boolean; text: string } | null>(null);
  const oauthBusyProvider = signal<string | null>(null);
  const oauthResult = signal<{ ok: boolean; text: string } | null>(null);

  async function handleOAuthLogin(pid: string, pname: string) {
    if (oauthBusyProvider()) return;
    oauthBusyProvider.set(pid);
    oauthResult.set(null);
    try {
      const res = await sipApi.oauthStart(pid);
      const fresh = await sipApi.getSettings();
      unifiedSettings.set(fresh);
      const label = res.email ? `${res.label}` : `${pname} 已连接`;
      oauthResult.set({ ok: true, text: `授权成功：${label}` });
      notify(`已完成 ${label} 授权登录`);
    } catch (e) {
      const msg = String(e).replace(/^Error:\s*/, "");
      oauthResult.set({ ok: false, text: msg });
      if (!msg.includes("取消")) {
        notify(`授权失败：${msg}`, "error");
      }
    } finally {
      oauthBusyProvider.set(null);
    }
  }

  async function handleOAuthCancel() {
    try {
      await sipApi.oauthCancel();
    } catch {
      // Ignore cancel errors
    }
    oauthBusyProvider.set(null);
  }

  async function handleOAuthLogout(pid: string, pname: string) {
    try {
      await sipApi.oauthLogout(pid);
      const fresh = await sipApi.getSettings();
      unifiedSettings.set(fresh);
      oauthResult.set({ ok: true, text: `已退出 ${pname} 账号` });
      notify(`已退出 ${pname} 登录`);
    } catch (e) {
      notify(`退出失败：${String(e)}`, "error");
    }
  }

  let doneTimer: ReturnType<typeof setTimeout> | null = null;
  function flashDone(mode: "save" | "default" | "deepseek") {
    savedDoneMode.set(mode);
    if (doneTimer) clearTimeout(doneTimer);
    doneTimer = setTimeout(() => savedDoneMode.set("none"), 2600);
  }

  const sub = computed(() => (unifiedSettings()?.subcast ?? {}) as Record<string, unknown>);
  const activeProv = computed(() =>
    unifiedSettings()?.providers?.find((p) => p.id === selectedProvider())
  );
  const activeModelEfforts = computed<string[]>(() => {
    const pid = selectedProvider();
    const prov = activeProv();
    const savedProvs = (sub().providers as Record<string, Record<string, unknown>> | undefined) ?? {};
    const effModel = normalizeModelId(pid, customModel().trim() || prov?.model || "");
    if (!effModel) return [];
    const savedMap = savedProvs[pid]?.modelEfforts;
    const presetMap = prov?.modelEfforts;
    for (const src of [savedMap, presetMap]) {
      if (src && typeof src === "object" && !Array.isArray(src)) {
        const list = (src as Record<string, unknown>)[effModel];
        if (Array.isArray(list)) {
          const clean = list.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
          if (clean.length > 0) return clean;
        }
      }
    }
    return [];
  });

  let cloudProvidersRef: ViewRef | null = null;
  let revealTimer: ReturnType<typeof setTimeout> | null = null;
  function revealCloudProvidersCard() {
    if (revealTimer) clearTimeout(revealTimer);
    revealTimer = setTimeout(() => {
      revealTimer = null;
      cloudProvidersRef?.reveal({ vertical: "center", animated: true });
    }, 80);
  }

  let hydrated = false;
  effect(() => {
    const u = unifiedSettings();
    if (hydrated || !u) return;
    hydrated = true;
    const focusId = settingsAiFocusProvider();
    const rawDef = sub().defaultProvider;
    const defId = typeof rawDef === "string" && rawDef ? rawDef : "deepseek";
    const matchedFocus =
      focusId && u.providers?.some((p) => p.id === focusId) ? focusId : null;
    const initId =
      matchedFocus ??
      (u.providers?.some((p) => p.id === defId) ? defId : (u.providers?.[0]?.id ?? "deepseek"));
    selectProv(initId);
    if (focusId) {
      settingsAiFocusProvider.set(null);
      if (matchedFocus) revealCloudProvidersCard();
    }
  });

  effect(() => {
    const focusId = settingsAiFocusProvider();
    const u = unifiedSettings();
    if (!hydrated || !focusId || !u) return;
    settingsAiFocusProvider.set(null);
    if (u.providers?.some((p) => p.id === focusId)) {
      selectProv(focusId);
      revealCloudProvidersCard();
    }
  });

  const activeTab = () => {
    const cur = settingsSubTab();
    return cur === "scenarios" || cur === "prompts" || cur === "automation" ? cur : "engines";
  };

  const defaultProviderId = computed(() => {
    const rawDp = sub().defaultProvider;
    return typeof rawDp === "string" && rawDp ? rawDp : "deepseek";
  });

  const defaultResolvedModel = computed(() => {
    const dp = defaultProviderId();
    const rawDm = sub().defaultModel;
    const dm = typeof rawDm === "string" ? rawDm : "";
    if (dm) return dm;
    if (dp.startsWith("cli-")) {
      const provs = (sub().providers as Record<string, Record<string, unknown>> | undefined) ?? {};
      return typeof provs[dp]?.model === "string" ? String(provs[dp].model) : "";
    }
    const prov = unifiedSettings()?.providers?.find((p) => p.id === dp);
    return prov?.model || "";
  });

  const defaultSummary = computed(() => {
    const dp = defaultProviderId();
    const m = defaultResolvedModel();
    if (dp.startsWith("cli-")) {
      const ag = localAgents().find((a) => a.id === dp);
      return `${ag?.name || dp.replace(/^cli-/, "")}${m ? ` · ${splitModelId(m).shortName}` : "（本机 Agent）"}`;
    }
    const prov = unifiedSettings()?.providers?.find((p) => p.id === dp);
    return `${prov?.name || dp}${m ? ` · ${splitModelId(m).shortName}` : ""}`;
  });

  const defaultImageEngineId = computed(() => {
    const raw = sub().imageProvider;
    return typeof raw === "string" ? raw : "";
  });

  const defaultImageSummary = computed(() => {
    const id = defaultImageEngineId();
    const rawMdl = sub().imageModel;
    const mdl = typeof rawMdl === "string" ? rawMdl.trim() : "";
    const labels: Record<string, string> = {
      "": "自动选择",
      doubao: "火山方舟 · Seedream",
      "image-custom": "自定义生图 API",
      "cli-codex": "本机 Codex CLI",
      "google-gemini": "Google Gemini",
      openai: "OpenAI",
      siliconflow: "硅基流动",
    };
    const base = labels[id] ?? id;
    return mdl ? `${base} · ${splitModelId(mdl).shortName}` : base;
  });

  const readyCloudCount = computed(
    () => (unifiedSettings()?.providers ?? []).filter((p) => p.hasKey || !p.needsKey).length
  );

  function selectProv(id: string) {
    selectedProvider.set(id);
    apiKeyInput.set("");
    editingApiKey.set(false);
    cloudTestResult.set(null);
    oauthResult.set(null);
    const p = unifiedSettings()?.providers?.find((x) => x.id === id);
    const savedProvs = (sub().providers as Record<string, Record<string, unknown>> | undefined) ?? {};
    const saved = savedProvs[id] ?? {};
    customBaseUrl.set(
      (typeof saved.baseUrl === "string" && saved.baseUrl) || p?.baseUrl || ""
    );
    customModel.set((typeof saved.model === "string" && saved.model) || p?.model || "");
    customEffort.set((typeof saved.effort === "string" && saved.effort) || p?.effort || "");
  }

  async function saveProvider(setAsDefault: boolean) {
    const u = unifiedSettings();
    if (!u || savingMode() !== "none") return;
    const mode = setAsDefault ? "default" : "save";
    savingMode.set(mode);
    try {
      const pid = selectedProvider();
      const prevProvs =
        ((u.subcast.providers as Record<string, Record<string, unknown>>) ?? {});
      const prevOne = prevProvs[pid] ?? {};
      const chosenModel = normalizeModelId(pid, customModel().trim() || activeProv()?.model || "");
      const prevModelsRaw = Array.isArray(prevOne.models)
        ? (prevOne.models as unknown[]).filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        : (activeProv()?.models ?? []);
      const prevModels = Array.from(new Set(prevModelsRaw.map((m) => normalizeModelId(pid, m)).filter(Boolean)));
      const nextModels =
        chosenModel && !prevModels.includes(chosenModel)
          ? [...prevModels, chosenModel]
          : prevModels;
      const nextSubcast: Record<string, unknown> = {
        ...u.subcast,
        providers: {
          ...prevProvs,
          [pid]: {
            ...prevOne,
            id: pid,
            baseUrl: customBaseUrl().trim() || activeProv()?.baseUrl || "",
            model: chosenModel,
            effort: activeModelEfforts().includes(customEffort()) ? customEffort() : "",
            models: nextModels,
          },
        },
      };
      if (setAsDefault) {
        nextSubcast.defaultProvider = pid;
        nextSubcast.chatProvider = pid;
        nextSubcast.chatModel = chosenModel;
      }
      const payload: Parameters<typeof sipApi.saveSettings>[0] = { subcast: nextSubcast };
      if (apiKeyInput().trim() !== "") {
        payload.apiKey = { provider: pid, key: apiKeyInput().trim() };
      }
      const saved = await sipApi.saveSettings(payload);
      unifiedSettings.set(saved);
      apiKeyInput.set("");
      editingApiKey.set(false);
      if (setAsDefault) {
        await switchChatModel(pid, customModel().trim() || activeProv()?.model || "");
      }
      flashDone(mode);
      notify(
        setAsDefault
          ? `已保存并设为默认（${activeProv()?.name ?? pid}）`
          : `已保存 ${activeProv()?.name ?? pid} 配置`
      );
    } catch (e) {
      notify(`保存失败：${String(e)}`, "error");
    } finally {
      savingMode.set("none");
    }
  }

  async function updateProviderModels(nextModels: string[], setAsCurrentModel?: string) {
    const u = unifiedSettings();
    if (!u) return;
    const pid = selectedProvider();
    const prevProvs =
      ((u.subcast.providers as Record<string, Record<string, unknown>>) ?? {});
    const prevOne = prevProvs[pid] ?? {};
    const deduped = Array.from(new Set(nextModels.map((m) => normalizeModelId(pid, m)).filter(Boolean)));
    const nextModelVal = normalizeModelId(pid, setAsCurrentModel ?? (customModel().trim() || activeProv()?.model || ""));
    const nextSubcast: Record<string, unknown> = {
      ...u.subcast,
      providers: {
        ...prevProvs,
        [pid]: {
          ...prevOne,
          id: pid,
          baseUrl: customBaseUrl().trim() || activeProv()?.baseUrl || "",
          model: nextModelVal,
          models: deduped,
        },
      },
    };
    try {
      const saved = await sipApi.saveSettings({ subcast: nextSubcast });
      unifiedSettings.set(saved);
      if (setAsCurrentModel) {
        customModel.set(setAsCurrentModel);
        notify(`已选用并添加模型：${setAsCurrentModel}`);
      } else {
        notify(`已更新 ${activeProv()?.name ?? pid} 常用模型列表（${deduped.length} 个）`);
      }
    } catch (e) {
      notify(`保存模型列表失败：${String(e)}`, "error");
    }
  }

  async function applyDeepSeekEverywhere() {
    const u = unifiedSettings();
    if (!u || savingMode() !== "none") return;
    savingMode.set("deepseek");
    try {
      const prevTts =
        ((u.subcast.ttsServices as Record<string, Record<string, unknown>>) ?? {});
      const prevDsVoice =
        typeof prevTts.deepseek?.voice === "string" && prevTts.deepseek.voice.trim()
          ? prevTts.deepseek.voice.trim()
          : "stella";
      const deepseekVoice = prevDsVoice === "tide" ? "tide" : "stella";
      const saved = await sipApi.saveSettings({
        subcast: {
          ...u.subcast,
          defaultProvider: "deepseek",
          defaultModel: "",
          chatProvider: "deepseek",
          chatModel: "",
          guideProvider: "",
          translateProvider: "",
          translateMode: "auto",
          asrEngine: "deepseek",
          ttsEngine: "deepseek",
          ttsVoice: deepseekVoice,
          ttsServices: {
            ...prevTts,
            deepseek: {
              ...(prevTts.deepseek ?? {}),
              voice: deepseekVoice,
            },
          },
        },
      });
      unifiedSettings.set(saved);
      await switchChatModel("deepseek", "");
      flashDone("deepseek");
      notify("已一键切换全局问答、导读、精翻、转写与朗读为 DeepSeek");
    } catch (e) {
      notify(`切换失败：${String(e)}`, "error");
    } finally {
      savingMode.set("none");
    }
  }

  async function runConnectionTest(providerId: string, model?: string) {
    if (testingId()) return;
    testingId.set(providerId);
    cloudTestResult.set(null);
    try {
      // Save pending key before testing if user typed one
      if (providerId === selectedProvider() && apiKeyInput().trim()) {
        await saveProvider(false);
      }
      const res = await sipApi.testLlm(providerId, model);
      const outcome = {
        ok: res.ok,
        text: `${res.ok ? "连接成功" : "需检查"} · ${res.model} (${res.ms} ms)${res.reply ? ` — ${res.reply}` : ""}`,
      };
      cloudTestResult.set(outcome);
      notify(res.ok ? `测试连通成功（${res.ms} ms）` : outcome.text, res.ok ? "info" : "error");
    } catch (e) {
      const outcome = { ok: false, text: `连接失败：${String(e)}` };
      cloudTestResult.set(outcome);
      notify(outcome.text, "error");
    } finally {
      testingId.set(null);
    }
  }

  return (
    <View class="gap-4">
      {/* Compact Global Engine Overview Bar */}
      <View class="rounded-2xl border border-border bg-card px-5 py-3.5 flex-row flex-wrap items-center justify-between gap-3">
        <View class="flex-1 min-w-0 gap-1">
          <View class="flex-row items-center gap-2">
            <BrandIcon
              providerId={defaultProviderId()}
              modelId={defaultResolvedModel()}
              size={15}
            />
            <Text class="text-[13px] font-semibold text-foreground">
              当前默认：{defaultSummary()}
            </Text>
          </View>
          <View class="flex-row flex-wrap items-center gap-2">
            <Text class="text-[11.5px] text-muted-foreground">
              已发现 {localAgents().length} 个本机 Agent · {readyCloudCount()} 个可用云端/本地接口
            </Text>
            <View
              onPress={() => settingsSubTab.set("scenarios")}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-1 rounded-md border border-border bg-sidebar hover:bg-accent px-2 py-0.5 active:opacity-75"
            >
              <If
                when={Boolean(defaultImageEngineId()) && defaultImageEngineId() !== "image-custom"}
                else={<Ico icon={ImageIcon} size={11} class={SIP_ACCENT.icon} />}
              >
                <BrandIcon providerId={defaultImageEngineId()} preferProvider size={11} />
              </If>
              <Text class="text-[11px] text-muted-foreground">
                默认生图：{defaultImageSummary()}
              </Text>
            </View>
          </View>
        </View>
        <SipButton
          testID="ai-quick-deepseek"
          label="一键切 DeepSeek"
          loadingLabel="切换中…"
          doneLabel="已切换"
          size="xs"
          variant="secondary"
          loading={() => savingMode() === "deepseek"}
          done={() => savedDoneMode() === "deepseek"}
          onPress={applyDeepSeekEverywhere}
        />
      </View>

      <SettingsSegmentedTabs
        tabs={[
          { id: "engines", label: t("settings.tabs.aiEngines") },
          { id: "scenarios", label: t("settings.tabs.aiScenarios") },
          { id: "prompts", label: t("settings.tabs.aiPrompts") },
          { id: "automation", label: t("settings.tabs.aiAutomation") },
        ]}
        value={activeTab}
        onChange={(id) => settingsSubTab.set(id)}
      />

      {/* Tab 1: Engines (Local CLI Agents + Cloud & Local API Providers) */}
      <If when={activeTab() === "engines"}>
        <View class="gap-5">
          <SettingsAiAgents />

          {/* Cloud & Local API Providers */}
          <View
            ref={(r) => {
              cloudProvidersRef = r;
            }}
            class="rounded-2xl border border-border bg-card p-5 gap-4"
          >
            <View class="flex-row items-center gap-2">
              <Ico icon={Cpu} size={14} class={SIP_ACCENT.icon} />
              <Text class="text-[14px] font-semibold text-foreground">
                云端与本机模型
              </Text>
              <Text class="text-[12px] text-muted-foreground">
                · 支持 OpenRouter、OpenAI、Anthropic 及 Ollama
              </Text>
            </View>

            {/* Provider Chips */}
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={unifiedSettings()?.providers ?? []}>
                {(p) => {
                  const active = () => selectedProvider() === p().id;
                  return (
                    <View
                      onPress={() => selectProv(p().id)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        active()
                          ? "flex-row items-center gap-1.5 rounded-lg border border-transparent bg-primary px-3 py-1.5 active:opacity-75"
                          : "flex-row items-center gap-1.5 rounded-lg border border-border bg-sidebar hover:bg-accent px-3 py-1.5 active:opacity-75"
                      }
                    >
                      <BrandIcon providerId={p().id} preferProvider size={14} />
                      <Text
                        class={
                          active()
                            ? "text-[12px] font-medium text-primary-foreground"
                            : "text-[12px] text-muted-foreground"
                        }
                      >
                        {p().name}
                      </Text>
                      <If when={p().hasKey || !p().needsKey}>
                        <Ico
                          icon={Check}
                          size={11}
                          class={active() ? "text-emerald-300" : "text-emerald-600"}
                        />
                      </If>
                    </View>
                  );
                }}
              </Each>
            </View>

            {/* Active Provider Editor */}
            <View class="rounded-xl border border-border bg-sidebar p-4 gap-3">
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-2">
                  <BrandIcon providerId={selectedProvider()} preferProvider size={16} />
                  <Text class="text-[13px] font-semibold text-foreground">
                    {activeProv()?.name ?? selectedProvider()} 配置
                  </Text>
                </View>
                <If
                  when={Boolean(activeProv()?.hasKey)}
                  else={
                    <View class="rounded-full bg-muted px-2.5 py-0.5">
                      <Text class="text-[11px] font-medium text-muted-foreground">
                        {selectedProvider() === "chatgpt"
                          ? "未登录"
                          : activeProv()?.needsKey
                            ? "未配置密钥"
                            : "免密钥（免费 / 本机）"}
                      </Text>
                    </View>
                  }
                >
                  <View class="flex-row items-center gap-1 rounded-full bg-emerald-50 dark:bg-emerald-950/50 px-2.5 py-0.5">
                    <Ico icon={Check} size={11} class="text-emerald-600 dark:text-emerald-400" />
                    <Text class="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                      {selectedProvider() === "chatgpt"
                        ? activeProv()?.oauthEmail
                          ? `已登录 · ${activeProv()?.oauthEmail}`
                          : "账号已连接"
                        : "已配置密钥"}
                    </Text>
                  </View>
                </If>
              </View>

              {/* OAuth One-Click Login Banner (ChatGPT SIWC / TokenDance / OpenRouter) */}
              <If when={Boolean(activeProv()?.oauthSupported)}>
                <View class="border-t border-border/60 pt-3 gap-2">
                  <View class="flex-row items-center justify-between gap-2">
                    <View class="flex-1 min-w-0 gap-0.5">
                      <Text class="text-[12px] font-semibold text-foreground">
                        {selectedProvider() === "chatgpt"
                          ? "ChatGPT 账号一键登录"
                          : `一键授权 ${activeProv()?.name ?? ""}`}
                      </Text>
                      <Text class="text-[11px] text-muted-foreground">
                        {selectedProvider() === "chatgpt"
                          ? "直连 ChatGPT Plus/Pro 套餐进行问答，无需 API Key"
                          : "浏览器授权后自动填充密钥，也可手动粘贴"}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                      <If when={oauthBusyProvider() === selectedProvider()}>
                        <SipButton
                          label="取消"
                          size="xs"
                          variant="ghost"
                          onPress={() => void handleOAuthCancel()}
                        />
                      </If>
                      <SipButton
                        testID={`oauth-login-${selectedProvider()}`}
                        label={
                          selectedProvider() === "chatgpt"
                            ? activeProv()?.hasKey
                              ? "重新登录"
                              : "ChatGPT 一键登录"
                            : activeProv()?.hasKey
                              ? "重新授权"
                              : "一键登录获取密钥"
                        }
                        loadingLabel="等待浏览器授权…"
                        loading={() => oauthBusyProvider() === selectedProvider()}
                        disabled={() =>
                          Boolean(oauthBusyProvider()) && oauthBusyProvider() !== selectedProvider()
                        }
                        icon={ExternalLink}
                        size="xs"
                        variant="primary"
                        onPress={() =>
                          void handleOAuthLogin(
                            selectedProvider(),
                            activeProv()?.name ?? selectedProvider()
                          )
                        }
                      />
                      <If when={Boolean(activeProv()?.hasKey) && selectedProvider() === "chatgpt"}>
                        <SipButton
                          label="退出登录"
                          size="xs"
                          variant="secondary"
                          onPress={() =>
                            void handleOAuthLogout(
                              selectedProvider(),
                              activeProv()?.name ?? "ChatGPT"
                            )
                          }
                        />
                      </If>
                    </View>
                  </View>
                  <If when={Boolean(oauthResult())}>
                    <Text
                      class={
                        oauthResult()?.ok
                          ? "text-[11px] text-emerald-600 dark:text-emerald-400"
                          : "text-[11px] text-red-600 dark:text-red-400"
                      }
                    >
                      {oauthResult()?.text ?? ""}
                    </Text>
                  </If>
                </View>
              </If>

              <If when={selectedProvider() !== "chatgpt" || Boolean(activeProv()?.hasKey)}>
                <View class="gap-3">
                  <If when={activeProv()?.needsKey !== false && selectedProvider() !== "chatgpt"}>
                    <SettingsSecretField
                      testID="ai-provider-api-key"
                      label="API Key"
                      hasSavedKey={() => Boolean(activeProv()?.hasKey)}
                      editing={() => editingApiKey()}
                      onToggleEdit={(v) => editingApiKey.set(v)}
                      value={() => apiKeyInput()}
                      onChange={(v) => apiKeyInput.set(v)}
                      placeholder={() => "sk-..."}
                    />
                  </If>

                  <View class="flex-row gap-3">
                    <If when={selectedProvider() !== "chatgpt"}>
                      <View class="flex-1 gap-1">
                        <Text class="text-[11px] font-medium text-muted-foreground">
                          接口地址 (Base URL)
                        </Text>
                        <View class="rounded-lg border border-border bg-card px-3 py-1.5">
                          <Input
                            value={customBaseUrl()}
                            placeholder={activeProv()?.baseUrl || "https://.../v1"}
                            onChange={(e) => customBaseUrl.set(e.value)}
                            class="text-[12px] text-foreground"
                          />
                        </View>
                      </View>
                    </If>
                    <View class="flex-1 gap-1">
                      <Text class="text-[11px] font-medium text-muted-foreground">
                        默认模型名
                      </Text>
                      <View class="rounded-lg border border-border bg-card px-3 py-1.5">
                        <Input
                          value={customModel()}
                          placeholder={activeProv()?.model || "如 deepseek-chat"}
                          onChange={(e) => customModel.set(e.value)}
                          class="text-[12px] text-foreground"
                        />
                      </View>
                    </View>
                  </View>

                  {/* Saved Models + Remote Model Pull / Search / Quick-Add */}
                  <ProviderModelCatalog
                    providerId={() => selectedProvider()}
                    providerName={() => activeProv()?.name ?? selectedProvider()}
                    baseUrl={() => customBaseUrl()}
                    apiKeyDraft={() => apiKeyInput()}
                    selectedModel={() => customModel()}
                    savedModels={() => activeProv()?.models ?? []}
                    onSelectModel={(m) => {
                      customModel.set(m);
                      if (!activeModelEfforts().includes(customEffort())) {
                        customEffort.set("");
                      }
                    }}
                    onUpdateSavedModels={updateProviderModels}
                  />

                  <If when={activeModelEfforts().length > 0}>
                    <View class="flex-row flex-wrap items-center gap-2 pt-0.5">
                      <Text class="text-[11px] font-medium text-muted-foreground">推理强度：</Text>
                      <MagpieEffortPicker
                        levels={activeModelEfforts}
                        value={customEffort}
                        onChange={(lvl) => customEffort.set(lvl)}
                        label="effort"
                        testIDPrefix={`cloud-effort-chip-${selectedProvider()}`}
                      />
                    </View>
                  </If>

                  <If when={cloudTestResult()}>
                    {(res) => (
                      <View
                        class={
                          res().ok
                            ? "rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 px-3 py-2"
                            : "rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 px-3 py-2"
                        }
                      >
                        <Text
                          class={
                            res().ok
                              ? "text-[12px] text-emerald-800 dark:text-emerald-300"
                              : "text-[12px] text-red-700 dark:text-red-300"
                          }
                        >
                          {res().text}
                        </Text>
                      </View>
                    )}
                  </If>

                  <View class="flex-row items-center justify-between pt-1">
                    <SipButton
                      label="测试连接"
                      loadingLabel="测试连接中…"
                      size="sm"
                      variant="secondary"
                      loading={() => testingId() === selectedProvider()}
                      disabled={() => Boolean(testingId()) && testingId() !== selectedProvider()}
                      onPress={() => runConnectionTest(selectedProvider(), customModel())}
                    />
                    <View class="flex-row items-center gap-2">
                      <SipButton
                        label="仅保存"
                        loadingLabel="保存中…"
                        doneLabel="已保存"
                        size="sm"
                        variant="secondary"
                        loading={() => savingMode() === "save"}
                        done={() => savedDoneMode() === "save"}
                        onPress={() => saveProvider(false)}
                      />
                      <SipButton
                        label="保存并设为默认"
                        loadingLabel="保存中…"
                        doneLabel="已设为默认"
                        size="sm"
                        variant="primary"
                        loading={() => savingMode() === "default"}
                        done={() => savedDoneMode() === "default"}
                        onPress={() => saveProvider(true)}
                      />
                    </View>
                  </View>
                </View>
              </If>
            </View>
          </View>
        </View>
      </If>

      {/* Tab 2: Per-Scenario Model Assignment */}
      <If when={activeTab() === "scenarios"}>
        <SettingsAiScenarios />
      </If>

      {/* Tab 3: Quick Prompts CRUD Management */}
      <If when={activeTab() === "prompts"}>
        <SettingsQuickPrompts />
      </If>

      {/* Tab 4: AI Auto-Generation & Background Automation Preferences */}
      <If when={activeTab() === "automation"}>
        <View class="gap-5">
          <View class="rounded-2xl border border-border bg-card p-5 gap-3.5">
            <View class="flex-row items-center gap-2">
              <Ico icon={SlidersHorizontal} size={14} class={SIP_ACCENT.icon} />
              <Text class="text-[14px] font-semibold text-foreground">AI 内容生成</Text>
              <Text class="text-[12px] text-muted-foreground">· 打开单集或阅读页时自动运行</Text>
            </View>
            <View class="rounded-xl border border-border bg-sidebar overflow-hidden">
              <SettingsSwitchRow
                title="打开卡片自动生成"
                desc="关闭后仍可查看已有卡片或手动生成"
                checked={() => Boolean(sipSettings().autoGenerateCards)}
                onToggle={() =>
                  void updateSipTypography({ autoGenerateCards: !sipSettings().autoGenerateCards })
                }
              />
              <SettingsSwitchRow
                borderedTop
                title="打开精读自动生成"
                desc="没有精读时，打开单集自动生成"
                checked={() => Boolean(sipSettings().autoGenerateDeep)}
                onToggle={() =>
                  void updateSipTypography({ autoGenerateDeep: !sipSettings().autoGenerateDeep })
                }
              />
              <SettingsSwitchRow
                borderedTop
                title="打开导读自动生成"
                desc="打开单集时补全要点和时间轴"
                checked={() => Boolean(sipSettings().autoGenerateGuide)}
                onToggle={() =>
                  void updateSipTypography({ autoGenerateGuide: !sipSettings().autoGenerateGuide })
                }
              />
            </View>
          </View>

          <View class="rounded-2xl border border-border bg-card p-5 gap-3.5">
            <View class="flex-row items-center gap-2">
              <Ico icon={SlidersHorizontal} size={14} class={SIP_ACCENT.icon} />
              <Text class="text-[14px] font-semibold text-foreground">外语与字幕自动化</Text>
              <Text class="text-[12px] text-muted-foreground">· 控制外语内容与字幕获取</Text>
            </View>
            <View class="rounded-xl border border-border bg-sidebar overflow-hidden">
              <SettingsSwitchRow
                title="外语字幕自动翻译"
                desc="打开英文视频或播客字幕时自动生成中文对照"
                checked={() => sipSettings().autoTranslateSubtitles !== false}
                onToggle={() =>
                  void updateSipTypography({
                    autoTranslateSubtitles: !(sipSettings().autoTranslateSubtitles !== false),
                  })
                }
              />
              <SettingsSwitchRow
                borderedTop
                title="外语标题自动双语"
                desc="翻译信息流与节目标题，以及随机漫步的标题和简介"
                checked={() => sipSettings().autoTranslateTitles !== false}
                onToggle={() =>
                  void updateSipTypography({
                    autoTranslateTitles: !(sipSettings().autoTranslateTitles !== false),
                  })
                }
              />
              <SettingsSwitchRow
                borderedTop
                title="打开节目自动获取字幕"
                desc="查找官方和社区字幕，关闭后可手动获取"
                checked={() => sipSettings().autoFetchSubtitles !== false}
                onToggle={() =>
                  void updateSipTypography({
                    autoFetchSubtitles: !(sipSettings().autoFetchSubtitles !== false),
                  })
                }
              />
            </View>
          </View>

          <View class="rounded-2xl border border-border bg-card p-5 gap-3">
            <View class="flex-row items-center justify-between gap-3">
              <View class="flex-1 min-w-0 gap-0.5">
                <View class="flex-row items-center gap-2">
                  <Ico icon={Feather} size={14} class={SIP_ACCENT.icon} />
                  <Text class="text-[14px] font-semibold text-foreground">AI 阅读记忆（MEMORY.md）</Text>
                </View>
                <Text class="text-[12px] text-muted-foreground">
                  {() => {
                    const len = getAiMemoryMarkdown().length;
                    return len > 0
                      ? `已启用透明 Markdown 记忆（${len} 字），伴读追问时自动遵循。`
                      : "用 Markdown 写下关注领域与伴读口吻，所有精读与追问自动遵循。";
                  }}
                </Text>
              </View>
              <SipButton
                label="编辑记忆"
                icon={Feather}
                variant="secondary"
                size="sm"
                testID="settings-edit-ai-memory-btn"
                onPress={() => openAiMemoryModal()}
              />
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}
