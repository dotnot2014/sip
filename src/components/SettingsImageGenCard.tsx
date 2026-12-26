/**
 * [INPUT]: SIP_ACCENT 提供品牌橙。depends on nsh primitives, Input from "nsh/base", sipApi, appStore (unifiedSettings, notify), Icons, SipButton, SettingsSecretField
 * [OUTPUT]: exports SettingsImageGenCard for configuring conversational image generation engine (Volcengine Ark Seedream, custom OpenAI-compat/Jimeng API, local Codex CLI, Google Gemini, OpenAI, SiliconFlow) and model catalog pull (style and aspect ratio live in ImageGenSetupDialog)
 * [POS]: Mounted inside SettingsAiScenarios below text scenario routing
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SIP_ACCENT } from "../utils/tokens";
import { computed, effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { isUnknownRouteError, sipApi } from "../api/client";
import { notify, unifiedSettings } from "../store/appStore";
import { BrandIcon } from "./BrandIcon";
import { Check, Ico, ImageIcon, RefreshCw } from "./Icons";
import { SettingsSecretField } from "./SettingsPrimitives";
import { SipButton } from "./SipButton";

const IMAGE_ENGINES = [
  { id: "", label: "自动选择", desc: "优先使用已配置的自定义/Seedream/Gemini/OpenAI/Codex" },
  { id: "doubao", label: "火山方舟 · Seedream", desc: "复用豆包（火山方舟）API Key，支持 Seedream 5.5 / 5.0 / 4.0" },
  { id: "image-custom", label: "自定义生图 API（即梦等）", desc: "兼容 OpenAI /v1/images/generations，如自建 jimeng-api" },
  { id: "cli-codex", label: "本机 Codex CLI", desc: "调用本机 Codex 内置生图（复用 ChatGPT 套餐额度）" },
  { id: "google-gemini", label: "Google Gemini", desc: "原生多模态生图（gemini-2.5-flash-image / Nano Banana）" },
  { id: "openai", label: "OpenAI", desc: "gpt-image-1 / dall-e-3" },
  { id: "siliconflow", label: "硅基流动", desc: "Kolors / Flux 等开源生图模型" },
] as const;

const IMAGE_MODEL_HINTS = [
  "image",
  "imagen",
  "seedream",
  "dall-e",
  "flux",
  "jimeng",
  "kolors",
  "cogview",
  "ideogram",
  "recraft",
  "wanx",
  "midjourney",
];

const FALLBACK_IMAGE_MODELS: Record<string, Array<{ id: string; name: string }>> = {
  "google-gemini": [
    { id: "gemini-2.5-flash-image", name: "Gemini 2.5 Flash Image (Nano Banana)" },
    { id: "gemini-3-pro-image-preview", name: "Gemini 3 Pro Image Preview" },
    { id: "imagen-4.0-generate-001", name: "Imagen 4.0" },
  ],
  doubao: [
    { id: "doubao-seedream-4-0-250828", name: "Seedream 4.0" },
    { id: "doubao-seedream-3-0-t2i-250415", name: "Seedream 3.0" },
  ],
  openai: [
    { id: "gpt-image-1", name: "GPT Image 1" },
    { id: "dall-e-3", name: "DALL·E 3" },
  ],
  siliconflow: [
    { id: "Kwai-Kolors/Kolors", name: "Kwai Kolors" },
    { id: "black-forest-labs/FLUX.1-schnell", name: "FLUX.1 Schnell" },
  ],
  "cli-codex": [{ id: "codex-image", name: "Codex 内置生图" }],
  "image-custom": [{ id: "jimeng-3.0", name: "即梦 3.0（按自定义接口填写）" }],
};

function isLikelyImageModelId(id: string): boolean {
  const low = id.toLowerCase();
  return IMAGE_MODEL_HINTS.some((h) => low.includes(h));
}

export function SettingsImageGenCard() {
  const sub = computed(() => (unifiedSettings()?.subcast ?? {}) as Record<string, unknown>);
  const selectedEngine = signal("");
  const modelInput = signal("");
  const customBaseUrl = signal("");
  const customApiKey = signal("");
  const editingCustomKey = signal(false);

  const saving = signal(false);
  const savedDone = signal(false);
  const fetchingModels = signal(false);
  const remoteModels = signal<Array<{ id: string; name: string }>>([]);
  const fetchError = signal("");

  let hydrated = false;
  effect(() => {
    const s = sub();
    if (hydrated || !unifiedSettings()) return;
    hydrated = true;
    selectedEngine.set(typeof s.imageProvider === "string" ? s.imageProvider : "");
    modelInput.set(typeof s.imageModel === "string" ? s.imageModel : "");
    customBaseUrl.set(typeof s.imageCustomBaseUrl === "string" ? s.imageCustomBaseUrl : "");
  });

  const activeEngineMeta = computed(
    () => IMAGE_ENGINES.find((e) => e.id === selectedEngine()) ?? IMAGE_ENGINES[0]
  );

  async function pullModels() {
    const pid = selectedEngine() || "doubao";
    if (fetchingModels()) return;
    fetchingModels.set(true);
    fetchError.set("");
    const baseUrl = pid === "image-custom" ? customBaseUrl().trim() || undefined : undefined;
    const apiKey = pid === "image-custom" ? customApiKey().trim() || undefined : undefined;
    try {
      const res = await sipApi.fetchImageModels({
        providerId: pid,
        baseUrl,
        apiKey,
      });
      remoteModels.set(res.models ?? []);
      if (res.models.length > 0 && !modelInput().trim()) {
        modelInput.set(res.models[0]!.id);
      }
      notify(`已拉取 ${res.models.length} 个可用生图模型`);
    } catch (e) {
      if (isUnknownRouteError(e)) {
        // Graceful fallback for older native shells that received an OTA TSX update before upgrading the full app
        let list: Array<{ id: string; name: string }> = [];
        try {
          const legacy = await sipApi.fetchProviderModels(pid, baseUrl, apiKey);
          list = (legacy.models ?? [])
            .filter((m) => isLikelyImageModelId(m.id))
            .map((m) => ({ id: m.id, name: m.name || m.id }));
        } catch {
          // fall through to curated defaults
        }
        if (list.length === 0) {
          list = FALLBACK_IMAGE_MODELS[pid] ?? [];
        }
        if (list.length > 0) {
          remoteModels.set(list);
          if (!modelInput().trim()) {
            modelInput.set(list[0]!.id);
          }
          notify(`已加载 ${list.length} 个推荐生图模型（建议在「关于与更新」升级完整版）`);
          return;
        }
      }
      const msg = String(e).replace(/^Error:\s*/, "");
      fetchError.set(msg);
      notify(`拉取生图模型失败：${msg}`, "error");
    } finally {
      fetchingModels.set(false);
    }
  }

  async function saveImageConfig() {
    const u = unifiedSettings();
    if (!u || saving()) return;
    saving.set(true);
    try {
      const patchSub: Record<string, unknown> = {
        ...u.subcast,
        imageProvider: selectedEngine(),
        imageModel: modelInput().trim(),
        imageCustomBaseUrl: customBaseUrl().trim(),
      };
      const payload: {
        subcast: Record<string, unknown>;
        apiKey?: { provider: string; key: string };
      } = { subcast: patchSub };
      if (selectedEngine() === "image-custom" && customApiKey().trim()) {
        payload.apiKey = { provider: "image.custom", key: customApiKey().trim() };
      }
      const saved = await sipApi.saveSettings(payload);
      unifiedSettings.set(saved);
      customApiKey.set("");
      editingCustomKey.set(false);
      savedDone.set(true);
      setTimeout(() => savedDone.set(false), 2200);
      notify("对话生图模型配置已保存");
    } catch (e) {
      notify(`保存生图配置失败：${String(e)}`, "error");
    } finally {
      saving.set(false);
    }
  }

  return (
    <View class="rounded-2xl border border-border bg-card p-5 gap-4">
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2">
          <Ico icon={ImageIcon} size={14} class={SIP_ACCENT.icon} />
          <Text class="text-[14px] font-semibold text-foreground">对话生图与视觉图解</Text>
          <Text class="text-[12px] text-muted-foreground">
            · 在学习助理、文章、播客和电子书问答中直接生成概念图与配图
          </Text>
        </View>
      </View>

      {/* Engine Chips */}
      <View class="flex-row flex-wrap gap-1.5">
        <Each of={[...IMAGE_ENGINES]}>
          {(eng) => {
            const active = () => selectedEngine() === eng().id;
            return (
              <View
                onPress={() => {
                  selectedEngine.set(eng().id);
                  remoteModels.set([]);
                  fetchError.set("");
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  active()
                    ? "flex-row items-center gap-1.5 rounded-lg border border-transparent bg-primary px-3 py-1.5 active:opacity-75"
                    : "flex-row items-center gap-1.5 rounded-lg border border-border bg-sidebar hover:bg-accent px-3 py-1.5 active:opacity-75"
                }
              >
                <If when={Boolean(eng().id) && eng().id !== "image-custom"}>
                  <BrandIcon providerId={eng().id} preferProvider size={13} />
                </If>
                <Text
                  class={
                    active()
                      ? "text-[12px] font-medium text-primary-foreground"
                      : "text-[12px] text-muted-foreground"
                  }
                >
                  {eng().label}
                </Text>
              </View>
            );
          }}
        </Each>
      </View>

      <View class="rounded-xl border border-border bg-sidebar p-4 gap-3">
        <Text class="text-[11.5px] text-muted-foreground">{activeEngineMeta().desc}</Text>

        {/* Custom OpenAI-compatible Image API (e.g. Jimeng API) */}
        <If when={selectedEngine() === "image-custom"}>
          <View class="gap-2.5">
            <View class="gap-1">
              <Text class="text-[11px] font-medium text-muted-foreground">
                生图接口地址 (Base URL，自动拼接 /images/generations)
              </Text>
              <View class="rounded-lg border border-border bg-card px-3 py-1.5">
                <Input
                  value={customBaseUrl()}
                  placeholder="https://example.com/jimeng-api/v1"
                  onChange={(e) => customBaseUrl.set(e.value)}
                  class="text-[12px] text-foreground"
                />
              </View>
            </View>
            <SettingsSecretField
              testID="image-custom-api-key"
              label="生图 API Key"
              hasSavedKey={() => Boolean(unifiedSettings()?.hasImageCustomKey)}
              editing={() => editingCustomKey()}
              onToggleEdit={(v) => editingCustomKey.set(v)}
              value={() => customApiKey()}
              onChange={(v) => customApiKey.set(v)}
              placeholder={() => "jm_... 或 sk-..."}
            />
          </View>
        </If>

        {/* Model ID + Fetch Remote Image Models */}
        <View class="flex-row items-end gap-2">
          <View class="flex-1 gap-1">
            <Text class="text-[11px] font-medium text-muted-foreground">
              生图模型 ID（留空使用该服务商推荐默认模型）
            </Text>
            <View class="rounded-lg border border-border bg-card px-3 py-1.5">
              <Input
                value={modelInput()}
                placeholder={
                  selectedEngine() === "doubao"
                    ? "doubao-seedream-5-0-flash-260915"
                    : selectedEngine() === "image-custom"
                      ? "jimeng-5.0"
                      : selectedEngine() === "google-gemini"
                        ? "gemini-2.5-flash-image"
                        : "留空自动选择"
                }
                onChange={(e) => modelInput.set(e.value)}
                class="text-[12px] text-foreground"
              />
            </View>
          </View>
          <If when={selectedEngine() !== "" && selectedEngine() !== "cli-codex"}>
            <SipButton
              label="拉取模型"
              loadingLabel="拉取中…"
              loading={() => fetchingModels()}
              icon={RefreshCw}
              size="sm"
              variant="secondary"
              onPress={() => void pullModels()}
            />
          </If>
        </View>

        <If when={Boolean(fetchError())}>
          <Text class="text-[11px] text-red-600 dark:text-red-400">{fetchError()}</Text>
        </If>

        <If when={remoteModels().length > 0}>
          <View class="flex-row flex-wrap gap-1.5">
            <Each of={remoteModels()}>
              {(m) => {
                const picked = () => modelInput().trim() === m().id;
                return (
                  <View
                    onPress={() => modelInput.set(m().id)}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      picked()
                        ? "rounded-md border border-transparent bg-primary px-2.5 py-1 active:opacity-75"
                        : "rounded-md border border-border bg-card hover:bg-accent px-2.5 py-1 active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        picked()
                          ? "text-[11px] font-medium text-primary-foreground"
                          : "text-[11px] text-foreground"
                      }
                    >
                      {m().id}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>

        {/* Save Row */}
        <View class="flex-row items-center justify-between gap-3 pt-1">
          <Text class="text-[11px] text-muted-foreground">
            风格与画幅可在「生成信息图」弹窗中随时选择并设为默认
          </Text>

          <SipButton
            label="保存生图配置"
            loadingLabel="保存中…"
            doneLabel="已保存"
            loading={() => saving()}
            done={() => savedDone()}
            icon={Check}
            size="sm"
            variant="primary"
            onPress={() => void saveImageConfig()}
          />
        </View>
      </View>
    </View>
  );
}
