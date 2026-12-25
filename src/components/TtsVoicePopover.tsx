/**
 * [INPUT]: ttsCatalog 提供本机音色、模型选项和共享加载状态。sipTts 立即试听并应用选择。
 * [OUTPUT]: macOS 支持打开朗读设置并刷新音色。TtsVoicePopover 只列出本机可用的系统音色。云端引擎沿用各自的模型与音色。
 * [POS]: Reusable voice & model picker popup anchored to TtsTransportBar across BookReaderWorkspace, ArticleReader, and DeepReader
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify, openSettingsPage, unifiedSettings } from "../store/appStore";
import { isMacPlatform } from "../utils/desktopPlatform";
import {
  SYSTEM_TTS_ENGINE, systemVoices, loadSystemVoices, loadingSystemVoices,
  engineDisplayName,
  findTtsPreset,
  formatTtsVoiceLabel,
  getRecentTtsChoices,
  getTtsModelOptions,
  isTtsEngineReady,
  persistRecentTtsChoices,
  persistTtsProfile,
  resolveActiveTtsProfile,
  TTS_VOICE_CATALOG,
  ttsChoiceKey,
  type TtsModelOption,
  type TtsProfile,
  type TtsRecentChoice,
  type TtsVoiceOption,
} from "../utils/ttsCatalog";
import { sipTts } from "../utils/ttsController";
import { SIP_ACCENT } from "../utils/tokens";
import { Check, Cpu, History, Ico, RefreshCw, Search, Settings, Square, Trash2, Volume2, X } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

const ENGINE_ORDER = [
  "edge",
  SYSTEM_TTS_ENGINE,
  "local",
  "doubao",
  "qwen",
  "openai",
  "deepseek",
  "mimo",
  "siliconflow",
  "minimax",
  "elevenlabs",
  "custom",
] as const;

function savedModelForEngine(engine: string): string {
  const u = unifiedSettings();
  const sub = (u?.subcast ?? {}) as Record<string, unknown>;
  const services = (sub.ttsServices as Record<string, Record<string, unknown>> | undefined) ?? {};
  const svc = services[engine] ?? (engine === "macos" ? services.system : undefined) ?? {};
  const preset = findTtsPreset(engine);
  const fromSvc = typeof svc.model === "string" ? svc.model.trim() : "";
  if (fromSvc) return fromSvc;
  if (preset?.model) return preset.model;
  return TTS_VOICE_CATALOG[engine]?.models?.[0]?.id ?? "";
}

function defaultVoiceForEngine(engine: string): string {
  const u = unifiedSettings();
  const sub = (u?.subcast ?? {}) as Record<string, unknown>;
  const services = (sub.ttsServices as Record<string, Record<string, unknown>> | undefined) ?? {};
  const svc = services[engine] ?? (engine === "macos" ? services.system : undefined) ?? {};
  const fromSvc = typeof svc.voice === "string" ? svc.voice.trim() : "";
  if (fromSvc) return fromSvc;
  const preset = findTtsPreset(engine);
  if (preset?.voice) return preset.voice;
  if (engine === SYSTEM_TTS_ENGINE) return systemVoices()[0]?.id || "";
  return TTS_VOICE_CATALOG[engine]?.voices[0]?.id || "";
}

function buildProfileFor(engine: string, voice: string, extra?: Partial<TtsRecentChoice>): TtsProfile {
  const u = unifiedSettings();
  const sub = (u?.subcast ?? {}) as Record<string, unknown>;
  const services = (sub.ttsServices as Record<string, Record<string, unknown>> | undefined) ?? {};
  const svc = services[engine] ?? (engine === "macos" ? services.system : undefined) ?? {};
  const preset = findTtsPreset(engine);
  const resolvedModel =
    extra?.model?.trim() ||
    (typeof svc.model === "string" && svc.model.trim()) ||
    preset?.model ||
    undefined;
  const resolvedResource =
    extra?.resource?.trim() ||
    (engine === "doubao" && resolvedModel ? resolvedModel : undefined) ||
    (typeof svc.resource === "string" && svc.resource.trim()) ||
    preset?.resource ||
    undefined;
  return {
    engine,
    voice,
    protocol: (typeof svc.protocol === "string" && svc.protocol) || preset?.protocol,
    model: resolvedModel,
    baseUrl: extra?.baseUrl || (typeof svc.baseUrl === "string" && svc.baseUrl) || preset?.baseUrl,
    resource: resolvedResource,
  };
}

export function TtsVoicePopover(props: {
  close: () => void;
  onSelectProfile?: (profile: TtsProfile) => void;
}) {
  const activeProfile = computed(() => sipTts.profile() || resolveActiveTtsProfile());
  const initialEngine = activeProfile().engine || "edge";
  const browseEngine = signal<string>(initialEngine);
  const selectedModel = signal<string>(activeProfile().model || savedModelForEngine(initialEngine));
  const query = signal("");
  const modelFeedback = signal<string | null>(null);
  let feedbackTimer: ReturnType<typeof setTimeout> | null = null;

  if (browseEngine() === SYSTEM_TTS_ENGINE) loadSystemVoices();

  cleanup(() => {
    sipTts.stopPreview();
    if (feedbackTimer) {
      clearTimeout(feedbackTimer);
      feedbackTimer = null;
    }
  });

  function flashModelFeedback(msg: string) {
    modelFeedback.set(msg);
    if (feedbackTimer) clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => {
      modelFeedback.set(null);
      feedbackTimer = null;
    }, 1800);
  }

  const recentList = computed<TtsRecentChoice[]>(() => getRecentTtsChoices());

  const engineOptions = computed(() => {
    const items = ENGINE_ORDER.map((id) => {
      const preset = findTtsPreset(id);
      const ready = isTtsEngineReady(id);
      return {
        id,
        label: engineDisplayName(id),
        needsKey: preset?.needsKey ?? false,
        hasKey: preset?.hasKey ?? true,
        ready,
      };
    });
    // Ready engines first so usable options are immediately reachable
    const readyItems = items.filter((item) => item.ready);
    const unconfiguredItems = items.filter((item) => !item.ready);
    return [...readyItems, ...unconfiguredItems];
  });

  const showMacVoiceGuide = computed(() => {
    if (!isMacPlatform() || browseEngine() !== SYSTEM_TTS_ENGINE) return false;
    if (loadingSystemVoices()) return false;
    const voices = systemVoices();
    return !voices.some(
      (v) => /^zh/i.test(v.lang) && (v.quality === "premium" || v.quality === "enhanced")
    );
  });
  const guideDismissed = signal(false);
  const refreshingVoices = signal(false);

  async function refreshSystemVoices() {
    if (refreshingVoices()) return;
    refreshingVoices.set(true);
    try {
      const { voices } = await sipApi.listSystemVoices();
      const next = voices ?? [];
      systemVoices.set(next);
      const hasHqZh = next.some(
        (v) => /^zh/i.test(v.lang) && (v.quality === "premium" || v.quality === "enhanced")
      );
      notify(
        hasHqZh
          ? `已刷新：检测到 ${next.length} 个音色，包含自然中文人声`
          : `已刷新：当前共 ${next.length} 个音色`
      );
    } catch (e) {
      notify(`刷新音色失败：${String(e)}`, "error");
    } finally {
      refreshingVoices.set(false);
    }
  }

  const browseEngineReady = computed(() => isTtsEngineReady(browseEngine()));

  const modelOptions = computed<TtsModelOption[]>(() =>
    getTtsModelOptions(browseEngine(), selectedModel())
  );

  const voicesForEngine = computed<TtsVoiceOption[]>(() => {
    const eng = browseEngine();
    if (eng === SYSTEM_TTS_ENGINE) {
      return systemVoices().map((v) => ({
        id: v.id,
        label: v.friendlyName || `${v.name} · ${v.lang}${v.quality === "premium" ? " (Premium)" : v.quality === "enhanced" ? " (Enhanced)" : ""}`,
      }));
    }
    const cat = TTS_VOICE_CATALOG[eng];
    const base = cat ? [...cat.voices] : [];
    const preset = findTtsPreset(eng);
    if (preset?.voice && !base.some((v) => v.id === preset.voice)) {
      base.unshift({ id: preset.voice, label: `默认音色（${preset.voice}）` });
    }
    const cur = activeProfile();
    if (cur.engine === eng && cur.voice && !base.some((v) => v.id === cur.voice)) {
      base.unshift({ id: cur.voice, label: `${cur.voice}（当前）` });
    }
    return base;
  });

  const filteredVoices = computed<TtsVoiceOption[]>(() => {
    const q = query().trim().toLocaleLowerCase();
    const list = voicesForEngine();
    if (!q) return list;
    return list.filter(
      (v) => v.label.toLocaleLowerCase().includes(q) || v.id.toLocaleLowerCase().includes(q)
    );
  });

  function switchEngine(eng: string) {
    browseEngine.set(eng);
    const active = activeProfile();
    selectedModel.set(
      active.engine === eng && active.model ? active.model : savedModelForEngine(eng)
    );
    modelFeedback.set(null);
    if (eng === SYSTEM_TTS_ENGINE) loadSystemVoices();
  }

  async function selectModel(modelId: string) {
    const eng = browseEngine();
    selectedModel.set(modelId);
    const active = activeProfile();
    // Hot-apply immediately if editing the currently active ready engine
    if (active.engine === eng && isTtsEngineReady(eng)) {
      const nextProf = buildProfileFor(eng, active.voice || defaultVoiceForEngine(eng), {
        model: modelId,
      });
      sipTts.applyProfile(nextProf);
      props.onSelectProfile?.(nextProf);
      flashModelFeedback("已切换");
      try {
        await persistTtsProfile(nextProf);
      } catch (e) {
        notify(`保存模型失败：${String(e)}`, "error");
      }
    }
  }

  async function selectVoice(profile: TtsProfile) {
    if (!isTtsEngineReady(profile.engine)) {
      notify(`请先在「语音设置」中为 ${engineDisplayName(profile.engine)} 配置 API Key`, "error");
      return;
    }
    sipTts.applyProfile(profile);
    props.onSelectProfile?.(profile);
    try {
      await persistTtsProfile(profile);
    } catch (e) {
      notify(`保存音色失败：${String(e)}`, "error");
    }
    props.close();
  }

  function quickApplyBrowseEngine() {
    const eng = browseEngine();
    const voice = defaultVoiceForEngine(eng);
    const prof = buildProfileFor(eng, voice, {
      model: selectedModel() || undefined,
    });
    void selectVoice(prof);
  }

  function audition(profile: TtsProfile) {
    if (!isTtsEngineReady(profile.engine)) {
      notify(`请先为 ${engineDisplayName(profile.engine)} 配置 API Key 后再试听`, "error");
      return;
    }
    sipTts.startPreview(profile);
  }

  async function clearRecent() {
    try {
      await persistRecentTtsChoices([]);
    } catch (e) {
      notify(`清空历史失败：${String(e)}`, "error");
    }
  }

  function openVoiceSettings() {
    sipTts.stopPreview();
    props.close();
    openSettingsPage("tts");
  }

  return (
    <View class="w-[376px] rounded-2xl border border-border bg-card shadow-2xl overflow-hidden flex-col">
      {/* Header */}
      <View class="px-3.5 pt-3 pb-2.5 border-b border-border gap-2">
        <View class="flex-row items-center justify-between">
          <Text class="text-[13px] font-semibold text-foreground">朗读引擎、模型与音色</Text>
          <View
            onPress={() => {
              sipTts.stopPreview();
              props.close();
            }}
            role="button"
            style={{ cursor: "pointer" }}
            class="w-6 h-6 rounded-md items-center justify-center hover:bg-accent active:opacity-75"
          >
            <Ico icon={X} size={13} class="text-muted-foreground" />
          </View>
        </View>

        {/* Search Input */}
        <View class="flex-row items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 h-8">
          <Ico icon={Search} size={13} class="text-muted-foreground" />
          <Input
            value={query()}
            onChange={(e) => query.set(e.value)}
            placeholder="搜索音色名称或 ID…"
            class="flex-1 text-[12px] text-foreground bg-transparent"
          />
          <If when={query().length > 0}>
            <View
              onPress={() => query.set("")}
              role="button"
              style={{ cursor: "pointer" }}
              class="w-5 h-5 rounded items-center justify-center hover:bg-accent"
            >
              <Ico icon={X} size={11} class="text-muted-foreground" />
            </View>
          </If>
        </View>

        {/* Engine Switcher Chips (Ready engines first; dot marks active playback engine) */}
        <View class="flex-row flex-wrap gap-1">
          <Each of={engineOptions()}>
            {(eng) => {
              const selected = () => browseEngine() === eng().id;
              const isCurrent = () => activeProfile().engine === eng().id;
              return (
                <View
                  onPress={() => switchEngine(eng().id)}
                  role="button"
                  tooltip={
                    eng().ready
                      ? undefined
                      : <SipTooltip label={`${eng().label} 尚未配置 API Key`} />
                  }
                  style={{ cursor: "pointer", opacity: eng().ready || selected() ? 1 : 0.55 }}
                  class={
                    selected()
                      ? "flex-row items-center gap-1 rounded-md px-2 py-1 bg-sip-dot/15"
                      : "flex-row items-center gap-1 rounded-md px-2 py-1 hover:bg-accent active:opacity-75"
                  }
                >
                  <If when={isCurrent()}>
                    <View class="w-1.5 h-1.5 rounded-full bg-sip-dot" />
                  </If>
                  <Text
                    class={
                      selected()
                        ? `text-[11px] font-semibold ${SIP_ACCENT.text}`
                        : "text-[11px] text-muted-foreground"
                    }
                  >
                    {eng().label}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </View>

      {/* Scrollable Body (explicit height prevents NSH/Yoga flex-1 collapse inside auto-height Popup) */}
      <Scroll style={{ height: 292 }} contentStyle={{ padding: 12, gap: 10 }}>
        {/* Unconfigured API Key Notice */}
        <If when={!browseEngineReady()}>
          <View class="flex-row items-center justify-between gap-2 rounded-xl border border-border bg-muted/50 px-3 py-2">
            <Text class="flex-1 text-[11.5px] text-muted-foreground leading-4">
              {engineDisplayName(browseEngine())} 尚未配置 API Key，配置后即可切换和试听。
            </Text>
            <View
              onPress={openVoiceSettings}
              role="button"
              style={{ cursor: "pointer" }}
              class="rounded-md bg-card border border-border px-2.5 py-1 hover:bg-accent active:opacity-75"
            >
              <Text class={`text-[11px] font-medium ${SIP_ACCENT.text}`}>去配置</Text>
            </View>
          </View>
        </If>

        {/* macOS Offline High-Quality Voice Download Guide */}
        <If when={showMacVoiceGuide() && !guideDismissed()}>
          <View class="rounded-xl border border-border bg-muted/50 px-3 py-2.5 gap-2">
            <View class="flex-row items-start justify-between gap-2">
              <Text class="flex-1 text-[11.5px] text-foreground leading-[17px]">
                在系统设置中下载中文音色后，点「刷新音色」即可选用。
              </Text>
              <View
                onPress={() => guideDismissed.set(true)}
                role="button"
                style={{ cursor: "pointer" }}
                class="w-5 h-5 rounded items-center justify-center hover:bg-accent active:opacity-75"
              >
                <Ico icon={X} size={11} class="text-muted-foreground" />
              </View>
            </View>
            <View class="flex-row items-center gap-2">
              <View
                onPress={() => {
                  void sipApi
                    .openSystemPath("x-apple.systempreferences:com.apple.Accessibility-Settings.extension?AX_SPOKEN_VOICE")
                    .catch(() => notify("请手动打开：系统设置 → 辅助功能 → 朗读内容 → 系统声音", "error"));
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-md border border-border bg-card px-2.5 py-1 hover:bg-accent active:opacity-75"
              >
                <Text class={`text-[11px] font-medium ${SIP_ACCENT.text}`}>打开系统设置</Text>
              </View>
              <View
                onPress={() => void refreshSystemVoices()}
                role="button"
                style={{ cursor: refreshingVoices() ? "default" : "pointer", opacity: refreshingVoices() ? 0.65 : 1 }}
                class="flex-row items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 hover:bg-accent active:opacity-75"
              >
                <If
                  when={refreshingVoices()}
                  else={<Ico icon={RefreshCw} size={11} class="text-muted-foreground" />}
                >
                  <SipSpinner size={10} />
                </If>
                <Text class="text-[11px] font-medium text-foreground">
                  {refreshingVoices() ? "刷新中…" : "刷新音色"}
                </Text>
              </View>
            </View>
          </View>
        </If>

        {/* Inline Model Selector (when engine exposes models) */}
        <If when={modelOptions().length > 0}>
          <View class="gap-1.5">
            <View class="flex-row items-center justify-between px-0.5">
              <View class="flex-row items-center gap-1">
                <Ico icon={Cpu} size={11.5} class="text-muted-foreground" />
                <Text class="text-[11px] font-medium text-muted-foreground">模型</Text>
              </View>
              <If when={Boolean(modelFeedback())}>
                <Text class={`text-[10.5px] font-medium ${SIP_ACCENT.text}`}>
                  ✓ {modelFeedback()}
                </Text>
              </If>
            </View>
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={modelOptions()}>
                {(m) => {
                  const isPicked = () => selectedModel() === m().id;
                  const canSwitch = () => modelOptions().length > 1;
                  return (
                    <View
                      onPress={() => {
                        if (canSwitch()) void selectModel(m().id);
                      }}
                      role={canSwitch() ? "button" : undefined}
                      style={{ cursor: canSwitch() ? "pointer" : "default" }}
                      class={
                        isPicked()
                          ? "flex-row items-center gap-1 rounded-md border border-sip-dot/25 bg-sip-dot/10 px-2 py-1"
                          : "flex-row items-center gap-1 rounded-md border border-border bg-background px-2 py-1 hover:bg-accent active:opacity-75"
                      }
                    >
                      <If when={isPicked()}>
                        <Ico icon={Check} size={11} class={SIP_ACCENT.icon} />
                      </If>
                      <Text
                        class={
                          isPicked()
                            ? `text-[11px] font-medium ${SIP_ACCENT.text}`
                            : "text-[11px] text-foreground"
                        }
                      >
                        {m().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>
        </If>

        {/* Engine Voice Catalog */}
        <View class="gap-1.5">
          <View class="flex-row items-center justify-between px-0.5">
            <Text class="text-[11px] font-medium text-muted-foreground">
              {engineDisplayName(browseEngine())} 音色（{filteredVoices().length}）
            </Text>
            <If when={browseEngineReady() && activeProfile().engine !== browseEngine()}>
              <View
                onPress={quickApplyBrowseEngine}
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-md bg-sip-dot/12 px-2 py-0.5 hover:bg-sip-dot/20 active:opacity-75"
              >
                <Text class={`text-[10.5px] font-medium ${SIP_ACCENT.text}`}>直接切换到此引擎</Text>
              </View>
            </If>
          </View>

          <If when={loadingSystemVoices() && browseEngine() === SYSTEM_TTS_ENGINE}>
            <View class="py-4 items-center justify-center flex-row gap-2">
              <SipSpinner size={13} />
              <Text class="text-[12px] text-muted-foreground">正在读取本机音色…</Text>
            </View>
          </If>
          <If when={!(loadingSystemVoices() && browseEngine() === SYSTEM_TTS_ENGINE) && filteredVoices().length === 0}>
            <Text class="text-[12px] text-muted-foreground py-3 px-1">
              {browseEngine() === SYSTEM_TTS_ENGINE && !systemVoices().length
                ? "未找到可用的本机音色，请安装系统语音包或切换朗读引擎。"
                : "未找到匹配的音色，请尝试其他关键词或切换引擎。"}
            </Text>
          </If>
          <View class="gap-1">
            <Each of={filteredVoices()}>
              {(item) => {
                const eng = () => browseEngine();
                const prof = () =>
                  buildProfileFor(eng(), item().id, {
                    model: selectedModel() || undefined,
                  });
                const isActive = () =>
                  activeProfile().engine === eng() &&
                  activeProfile().voice === item().id &&
                  (!selectedModel() || !activeProfile().model || activeProfile().model === selectedModel());
                const previewKey = () => `${eng()}:${item().id}`;
                const isPreviewing = () => sipTts.previewingVoice() === previewKey();
                return (
                  <View
                    style={{ opacity: browseEngineReady() ? 1 : 0.6 }}
                    class={
                      isActive()
                        ? "flex-row items-center justify-between gap-2 rounded-lg bg-sip-dot/12 px-2.5 h-9"
                        : "flex-row items-center justify-between gap-2 rounded-lg border border-border/60 hover:bg-accent px-2.5 h-9"
                    }
                  >
                    <View
                      onPress={() => void selectVoice(prof())}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-1 min-w-0 flex-row items-center gap-1.5 h-full"
                    >
                      <If when={isActive()}>
                        <Ico icon={Check} size={12.5} class={SIP_ACCENT.icon} />
                      </If>
                      <Text
                        class={
                          isActive()
                            ? `text-[12px] font-medium ${SIP_ACCENT.text} line-clamp-1`
                            : "text-[12px] text-foreground line-clamp-1"
                        }
                      >
                        {item().label}
                      </Text>
                    </View>
                    <View
                      onPress={() => audition(prof())}
                      role="button"
                      tooltip={<SipTooltip label={() => (isPreviewing() ? "停止试听" : "试听（不中断进度）")} />}
                      style={{ cursor: "pointer" }}
                      class="w-7 h-7 rounded-md items-center justify-center hover:bg-background/70 active:opacity-75"
                    >
                      <If
                        when={isPreviewing() && sipTts.state() === "loading"}
                        else={
                          <Ico
                            icon={isPreviewing() ? Square : Volume2}
                            size={12.5}
                            class={isPreviewing() ? SIP_ACCENT.icon : "text-muted-foreground"}
                          />
                        }
                      >
                        <SipSpinner size={12} />
                      </If>
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>

        {/* Recent Used Section (hidden while searching) */}
        <If when={recentList().length > 0 && !query().trim()}>
          <View class="gap-1.5 pt-1 border-t border-border/60">
            <View class="flex-row items-center justify-between px-0.5">
              <View class="flex-row items-center gap-1">
                <Ico icon={History} size={11.5} class="text-muted-foreground" />
                <Text class="text-[11px] font-medium text-muted-foreground">最近使用</Text>
              </View>
              <View
                onPress={() => void clearRecent()}
                role="button"
                tooltip={<SipTooltip label="清空最近使用" />}
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent active:opacity-75"
              >
                <Ico icon={Trash2} size={11} class="text-muted-foreground" />
                <Text class="text-[10.5px] text-muted-foreground">清空</Text>
              </View>
            </View>
            <View class="gap-1">
              <Each of={recentList()}>
                {(entry) => {
                  const prof = () => buildProfileFor(entry().engine, entry().voice, entry());
                  const isActive = () => ttsChoiceKey(activeProfile()) === ttsChoiceKey(entry());
                  const previewKey = () => `${entry().engine}:${entry().voice}`;
                  const isPreviewing = () => sipTts.previewingVoice() === previewKey();
                  return (
                    <View
                      class={
                        isActive()
                          ? "flex-row items-center justify-between gap-2 rounded-lg bg-sip-dot/12 px-2.5 h-9"
                          : "flex-row items-center justify-between gap-2 rounded-lg bg-muted/40 hover:bg-accent px-2.5 h-9"
                      }
                    >
                      <View
                        onPress={() => void selectVoice(prof())}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="flex-1 min-w-0 flex-row items-center gap-1.5 h-full"
                      >
                        <If when={isActive()}>
                          <Ico icon={Check} size={12.5} class={SIP_ACCENT.icon} />
                        </If>
                        <Text
                          class={
                            isActive()
                              ? `text-[12px] font-medium ${SIP_ACCENT.text} line-clamp-1`
                              : "text-[12px] text-foreground line-clamp-1"
                          }
                        >
                          {formatTtsVoiceLabel(entry().engine, entry().voice, systemVoices())}
                          {entry().model ? ` · ${entry().model}` : ""}
                        </Text>
                      </View>
                      <View
                        onPress={() => audition(prof())}
                        role="button"
                        tooltip={<SipTooltip label={() => (isPreviewing() ? "停止试听" : "试听")} />}
                        style={{ cursor: "pointer" }}
                        class="w-7 h-7 rounded-md items-center justify-center hover:bg-background/70 active:opacity-75"
                      >
                        <If
                          when={isPreviewing() && sipTts.state() === "loading"}
                          else={
                            <Ico
                              icon={isPreviewing() ? Square : Volume2}
                              size={12.5}
                              class={isPreviewing() ? SIP_ACCENT.icon : "text-muted-foreground"}
                            />
                          }
                        >
                          <SipSpinner size={12} />
                        </If>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>
        </If>
      </Scroll>

      {/* Footer: Open Full Voice Settings */}
      <View class="px-3 py-2 border-t border-border bg-muted/20 flex-row items-center justify-between">
        <Text class="text-[11px] text-muted-foreground">试听不中断原进度 · 密钥管理</Text>
        <View
          onPress={openVoiceSettings}
          role="button"
          style={{ cursor: "pointer" }}
          class="flex-row items-center gap-1 rounded-md px-2 py-1 hover:bg-accent active:opacity-75"
        >
          <Ico icon={Settings} size={12} class="text-muted-foreground" />
          <Text class="text-[11.5px] font-medium text-foreground">语音设置</Text>
        </View>
      </View>
    </View>
  );
}
