/**
 * [INPUT]: companionReading 提供与侧栏同步的排版控件。扩展本地设置、Sip 本机桥接状态、AI 模型目录、本机语音清单与云端 ASR、TTS 配置。
 * [OUTPUT]: Safari 在设置内修改快捷键并分别说明网站与系统授权。区分视频整体缩放和逐行字号。渲染双栏设置页：支持乔木剪藏式可编辑三连击快捷键（默认 t/b/s/h）、Sip 桌面端式 AI 三分页（模型与 CLI + 拉取模型弹窗 / 6 场景分配 / 角色与排版）、ASR 弹窗与云端朗读服务选择。
 * [POS]: Sip 浏览器扩展独立设置页入口控制器。严禁原生 alert/confirm/prompt/title、左竖线、悬停抖动或 AI 闪烁星星图标。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { safariExtension } from "../../lib/companionWindow.ts";
import { bindCloudTts, cloudEnabled, loadTtsSettings, serviceRow } from "./cloudTtsSettings.ts";
import {
  cbIcon,
  escapeHtml,
  formatEffortShort,
  personaAvatarSrc,
  resolveCompanionPersonas,
} from "../../lib/companionPresentation.ts";
import { createReading, readingControls } from "../../lib/companionReading.ts";
import { READING_CONTROLS_CSS } from "../../lib/companionReadingStyles.ts";
import { normalizeHost } from "../../lib/domainRules.ts";
import { classifyMicError, queryMicPermission, type MicPermissionState } from "../../lib/micPermission.ts";
import {
  DEFAULT_QUICK_PROMPTS,
  QUICK_PROMPT_SCOPES,
  deleteQuickPromptFromList,
  filterQuickPrompts,
  listQuickPromptCategories,
  loadLocalQuickPromptsStore,
  moveQuickPromptInList,
  upsertQuickPromptInList,
  watchQuickPrompts,
} from "../../lib/quickPrompts.ts";
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTIONS,
  SHORTCUT_KEY_CHOICES,
  buildCanonicalShortcut,
  decomposeShortcut,
  findShortcutConflict,
  formatModifiersPreview,
  formatShortcut,
  hasCustomShortcuts,
  isMacPlatform,
  parseCommandShortcut,
  resolveEffectiveShortcuts,
  shortcutFromKeyboardEvent,
  type ShortcutActionId,
} from "../../lib/shortcuts.ts";
import { getBrowserRuntime, sendBgMessage } from "../../lib/storage.ts";
import {
  DEFAULT_TRIPLE_KEY_MAP,
  TRIPLE_COMMANDS,
  normalizeTripleKeyMap,
  validateTripleKeyMap,
  type TripleCommand,
} from "../../lib/tripleKey.ts";
import {
  DEFAULT_EXT_SETTINGS,
  SELECTION_TOOLBAR_CATALOG,
  normalizeSelectionToolbarItems,
  normalizeVocabHighlightStyle,
  type AiCatalogResponse,
  type AiScenarioId,
  type AiScenarioRoute,
  type BilingualDisplayMode,
  type BilingualStyle,
  type BridgeStatus,
  type DifficultMode,
  type EnglishLevel,
  type ExtSettings,
  type QuickPromptItem,
  type QuickPromptScope,
  type QuickPromptsResponse,
  type SelectionActionMode,
  type SelectionToolbarAction,
  type TranslateEngine,
  type TranslatePersona,
  type VocabHighlightStyle,
} from "../../lib/types.ts";

type SectionId = "general" | "sites" | "companion" | "prompts" | "translation" | "learning" | "media" | "about";
type CompanionSubTab = "engines" | "scenarios" | "style";

interface StandalonePresetView {
  id: string;
  name: string;
  tier: "oauth" | "api" | "local";
  protocol: string;
  baseUrl: string;
  keyRequired: boolean;
  keyHelpUrl?: string;
  oauthKind?: string;
  note: string;
  defaultModel: string;
  models: Array<{ id: string; name: string }>;
}

interface StandaloneRedactedAccount {
  id: string;
  name: string;
  protocol: string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMask: string;
  hasOAuth: boolean;
  oauthEmail?: string;
  oauthPlan?: string;
  fetchedModels?: string[];
  usable: boolean;
  enabled: boolean;
}

interface CloudAsrPresetView {
  id: string;
  label: string;
  protocol: string;
  baseUrl: string;
  defaultModel: string;
  models: string[];
  keyHelpUrl?: string;
  note: string;
}

interface CloudAsrProfileView {
  id: string;
  name?: string;
  provider: string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMask: string;
  protocol: string;
  useContext: boolean;
}

interface LocalVoiceCatalog {
  asr: Array<{ id: string; name: string; installed: boolean; size: number }>;
  tts?: {
    supported: boolean;
    models: Array<{ id: string; installed: boolean; bytes: number }>;
  };
  downloads: Array<{ id: string; progress: number; done: boolean; error?: string }>;
}

type ModalState =
  | null
  | { kind: "provider-picker"; query: string }
  | {
      kind: "provider-edit";
      id: string;
      apiKeyDraft: string;
      baseUrlDraft: string;
      modelDraft: string;
      showKey: boolean;
      fetchedModels: string[];
      fetchBusy: boolean;
      fetchMsg: string;
      fetchErr: boolean;
      testBusy: boolean;
      testMsg: string;
      testErr: boolean;
      confirmRemove: boolean;
      modelQuery: string;
    }
  | { kind: "asr-picker" }
  | {
      kind: "asr-cloud-edit";
      id: string;
      isNew: boolean;
      provider: string;
      name: string;
      baseUrl: string;
      model: string;
      apiKeyDraft: string;
      hasExistingKey: boolean;
      apiKeyMask: string;
      protocol: string;
      showKey: boolean;
      testBusy: boolean;
      testMsg: string;
      testErr: boolean;
      confirmRemove: boolean;
    }
  | { kind: "asr-local"; confirmInstallId: string }
  | {
      kind: "prompt-edit";
      id: string | null;
      title: string;
      slash: string;
      category: string;
      scope: QuickPromptScope;
      body: string;
      builtin: boolean;
      saving: boolean;
      err: string;
    }
  | { kind: "support"; focus?: "wechat" | "reward" };

const NAV_GROUPS: Array<{ label: string; items: Array<{ id: SectionId; icon: string; label: string }> }> = [
  {
    label: "连接与通用",
    items: [
      { id: "general", icon: "sliders", label: "连接与快捷键" },
      { id: "sites", icon: "globe", label: "网站规则" },
    ],
  },
  {
    label: "AI 伴读",
    items: [
      { id: "companion", icon: "feather", label: "AI 伴读助手" },
      { id: "prompts", icon: "zap", label: "快捷提示词" },
    ],
  },
  {
    label: "阅读、翻译与学习",
    items: [
      { id: "translation", icon: "languages", label: "翻译与划词" },
      { id: "learning", icon: "bookOpen", label: "英语与网页工具" },
      { id: "media", icon: "headphones", label: "视频字幕与语音" },
    ],
  },
  {
    label: "关于",
    items: [{ id: "about", icon: "help", label: "关于 Sip" }],
  },
];

const SCENARIO_ROWS: Array<{
  id: AiScenarioId;
  title: string;
  desc: string;
  allowFree?: boolean;
}> = [
  { id: "default", title: "全局默认", desc: "未单独指定的场景都会跟随这里" },
  { id: "ask", title: "网页伴读与选文问答", desc: "侧栏 / 抽屉对话与引用文本提问" },
  { id: "summarize", title: "网页摘要与导读", desc: "生成一句话核心与要点提炼" },
  { id: "translate", title: "双语对照与划词翻译", desc: "网页双语与选区 AI 精译", allowFree: true },
  { id: "analyze", title: "长难句析句", desc: "拆解主干与修饰结构" },
  { id: "vision", title: "网页图片解读", desc: "翻译图表与信息图文字" },
];

const TRIPLE_KEY_LABELS: Record<TripleCommand, string> = {
  bilingual: "翻译/双语",
  companion: "伴读",
  clip: "剪藏",
  vocab: "生词高亮",
};

const app = document.getElementById("app")!;

let section: SectionId = "general";
let companionTab: CompanionSubTab = "engines";
let settings: ExtSettings = { ...DEFAULT_EXT_SETTINGS };
const reading = createReading(app, prefs => { settings = { ...settings, ...prefs }; });
const readingStyle = document.createElement("style");
readingStyle.textContent = READING_CONTROLS_CSS;
document.head.appendChild(readingStyle);
let status: BridgeStatus = { connected: false, bridgeUrl: "http://127.0.0.1:41937" };
let catalog: AiCatalogResponse | null = null;
let catalogLoading = false;
let pairBusy = false;
let pairOpen = false;
let saveMsg = "";
let saveErr = false;
let saveTimer: number | undefined;
let resetArmed = false;
let resetTimer: number | undefined;
let menuOpen = false;
let tripleKeyError = "";

let standaloneState: {
  oauthSupported: boolean;
  presets: StandalonePresetView[];
  activeProviderId: string;
  activeModel: string;
  accounts: Record<string, StandaloneRedactedAccount>;
  pendingSync: { highlights: number; vocab: number; clips: number; total: number };
  dictStats: { coreCount: number; customCount: number; totalCount: number };
} | null = null;
let oauthBusyKind = "";
let oauthManualHint = "";
let syncBusy = false;

let cloudAsrState: {
  presets: CloudAsrPresetView[];
  activeProfileId: string;
  profiles: CloudAsrProfileView[];
} | null = null;
let localVoiceCatalog: LocalVoiceCatalog | null = null;
let localVoiceBusy = false;
let localVoicePoll: number | undefined;
let localVoiceError = "";
let confirmTtsInstallId = "";
let liveCommands: Record<string, string> | null = null;

async function refreshLiveCommands(): Promise<void> {
  const api = (getBrowserRuntime() as { commands?: { getAll?: () => Promise<Array<{ name?: string; shortcut?: string }>> } } | undefined)?.commands;
  if (typeof api?.getAll !== "function") return;
  try {
    const list = await api.getAll();
    if (Array.isArray(list)) {
      const map: Record<string, string> = {};
      for (const c of list) {
        if (c?.name) map[c.name] = (c.shortcut || "").trim();
      }
      liveCommands = map;
    }
  } catch {
    // 忽略不支持 commands.getAll 的浏览器
  }
}
let micPermState: MicPermissionState = "unknown";
let micPermStatus: PermissionStatus | null = null;
let micPermBusy = false;
let micPermMsg = "";
let micPermErr = false;

async function refreshMicPermission(): Promise<void> {
  const { state, status } = await queryMicPermission();
  micPermState = state;
  if (micPermStatus !== status) {
    if (micPermStatus) micPermStatus.onchange = null;
    micPermStatus = status;
    if (micPermStatus) {
      micPermStatus.onchange = () => {
        micPermState =
          micPermStatus?.state === "granted" || micPermStatus?.state === "prompt" || micPermStatus?.state === "denied"
            ? micPermStatus.state
            : "unknown";
        if (micPermState === "granted") {
          micPermMsg = "";
          micPermErr = false;
        }
        if (section === "media") render();
      };
    }
  }
  if (section === "media") render();
}

let modal: ModalState = null;
let backdropDownInsideModal = false;

let quickPrompts: QuickPromptItem[] = DEFAULT_QUICK_PROMPTS.map((x) => ({ ...x }));
let quickPromptsSynced = false;
let quickPromptsBusy = false;
let promptQuery = "";
let promptCat = "all";
let confirmDeletePromptId = "";
let resetPromptsArmed = false;
let resetPromptsTimer: number | undefined;
let brewCopied = false;
let brewCopyTimer: number | undefined;
let wechatCopied = false;
let wechatCopyTimer: number | undefined;
let recordingShortcut: ShortcutActionId | null = null;
let shortcutError = "";
let recordingPort: {
  disconnect?: () => void;
  onMessage?: { addListener: (cb: (msg: unknown) => void) => void };
} | null = null;
let recordingSawModifier = false;
let recordingCapturedMain = false;
let recordingInterceptTimer: number | undefined;
let manualPickerOpen = false;
let manualMods = { mod: false, ctrl: false, alt: true, shift: true };
let manualCode = "KeyT";

function stopRecordingShortcut(clearErr = true): void {
  if (recordingPort) {
    try {
      recordingPort.disconnect?.();
    } catch {
      // ignore disconnect errors
    }
    recordingPort = null;
  }
  clearTimeout(recordingInterceptTimer);
  recordingInterceptTimer = undefined;
  recordingShortcut = null;
  recordingSawModifier = false;
  recordingCapturedMain = false;
  manualPickerOpen = false;
  if (clearErr) shortcutError = "";
}

function commitRecordedShortcut(id: ShortcutActionId, canonical: string): void {
  const conflictId = findShortcutConflict(id, canonical, settings.customShortcuts);
  if (conflictId) {
    const row = SHORTCUT_ROWS.find((r) => r.id === conflictId);
    shortcutError = `与「${row?.name || conflictId}」冲突，请换一个组合键`;
    recordingCapturedMain = true;
    recordingSawModifier = false;
    render();
    return;
  }
  const next = { ...(settings.customShortcuts ?? {}) };
  if (canonical === DEFAULT_SHORTCUTS[id]) {
    delete next[id];
  } else {
    next[id] = canonical;
  }
  stopRecordingShortcut(true);
  void savePatch({ customShortcuts: next }, "快捷键已更新");
}

function startRecordingShortcut(id: ShortcutActionId): void {
  stopRecordingShortcut(true);
  recordingShortcut = id;
  shortcutError = "";
  recordingSawModifier = false;
  recordingCapturedMain = false;
  manualPickerOpen = false;
  const eff = resolveEffectiveShortcuts(settings.customShortcuts)[id];
  const parsed = decomposeShortcut(eff);
  manualMods = parsed
    ? { mod: parsed.mod, ctrl: parsed.ctrl, alt: parsed.alt, shift: parsed.shift }
    : { mod: false, ctrl: false, alt: true, shift: true };
  manualCode = parsed?.code ?? "KeyT";

  try {
    const connect = (
      getBrowserRuntime()?.runtime as {
        connect?: (info: { name: string }) => {
          disconnect?: () => void;
          onMessage?: { addListener: (cb: (msg: unknown) => void) => void };
        };
      } | undefined
    )?.connect;
    if (typeof connect === "function") {
      const port = connect({ name: "sip-shortcut-recorder" });
      recordingPort = port;
      port?.onMessage?.addListener((raw) => {
        if (!recordingShortcut) return;
        const msg = (raw ?? {}) as { type?: string; command?: string; shortcut?: string };
        if (msg.type !== "COMMAND_INTERCEPTED") return;
        clearTimeout(recordingInterceptTimer);
        recordingInterceptTimer = undefined;
        recordingCapturedMain = true;
        recordingSawModifier = false;
        const cmd = String(msg.command ?? "");
        const canonical =
          parseCommandShortcut(String(msg.shortcut ?? ""), isMacPlatform()) ||
          parseCommandShortcut(liveCommands?.[cmd] || "", isMacPlatform()) ||
          ((SHORTCUT_ACTIONS as readonly string[]).includes(cmd)
            ? DEFAULT_SHORTCUTS[cmd as ShortcutActionId]
            : null);
        if (canonical) {
          commitRecordedShortcut(recordingShortcut, canonical);
        } else {
          shortcutError = "该快捷键已被浏览器命令占用，可换一组或点「手动选键」";
          render();
        }
      });
    }
  } catch {
    recordingPort = null;
  }

  render();
  app.querySelector<HTMLButtonElement>(".kbd-btn.recording")?.focus();
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "true");
    ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function readInitialSection(): SectionId {
  const h = location.hash.replace(/^#/, "") as SectionId;
  const valid = new Set<SectionId>(["general", "sites", "companion", "prompts", "translation", "learning", "media", "about"]);
  return valid.has(h) ? h : "general";
}

function showSaved(msg = "已自动保存", isErr = false): void {
  saveMsg = msg;
  saveErr = isErr;
  const badge = app.querySelector<HTMLElement>("#saveBadge");
  if (badge) {
    badge.textContent = msg;
    badge.className = `save-badge ${isErr ? "err" : "show"}`;
  }
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveMsg = "";
    saveErr = false;
    const b = app.querySelector<HTMLElement>("#saveBadge");
    if (b) b.className = "save-badge";
  }, 1900);
}

async function savePatch(patch: Partial<ExtSettings>, tip = "已自动保存"): Promise<void> {
  settings = { ...settings, ...patch };
  try {
    const res = await sendBgMessage<{ ok?: boolean; settings?: ExtSettings; error?: string }>({
      type: "SIP_SAVE_SETTINGS",
      patch,
    });
    if (res?.settings) settings = { ...settings, ...res.settings };
    if (res?.ok === false) {
      showSaved(res.error || "保存失败", true);
    } else {
      showSaved(tip, false);
    }
  } catch (e) {
    showSaved(e instanceof Error ? e.message : "保存失败", true);
  }
  render();
}

async function loadCatalog(force = false): Promise<void> {
  if (catalogLoading && !force) return;
  catalogLoading = true;
  render();
  try {
    const res = await sendBgMessage<AiCatalogResponse>({ type: "SIP_AI_CATALOG" });
    if (res?.ok) catalog = res;
  } catch {
    // 离线保留空目录
  } finally {
    catalogLoading = false;
    render();
  }
}

async function loadLocalVoiceCatalog(silent = false): Promise<void> {
  if (!status.connected) {
    localVoiceCatalog = null;
    localVoiceError = "";
    return;
  }
  if (!silent) {
    localVoiceBusy = true;
    localVoiceError = "";
  }
  try {
    const res = await sendBgMessage<LocalVoiceCatalog & { ok?: boolean; error?: string }>({
      type: "SIP_LOCAL_VOICE",
      action: "models",
    });
    if (res && Array.isArray(res.asr)) {
      localVoiceCatalog = {
        asr: res.asr,
        tts: res.tts,
        downloads: Array.isArray(res.downloads) ? res.downloads : [],
      };
      localVoiceError = "";
      clearTimeout(localVoicePoll);
      if (localVoiceCatalog.downloads.some((d) => !d.done)) {
        localVoicePoll = window.setTimeout(() => {
          void loadLocalVoiceCatalog(true).then(() => render());
        }, 1500);
      }
    } else if (res?.error) {
      localVoiceError = res.error;
    }
  } catch (e) {
    localVoiceError = e instanceof Error ? e.message : "未能读取本机语音模型";
  } finally {
    localVoiceBusy = false;
    if (section === "media" || modal?.kind === "asr-local") render();
  }
}

async function loadStandaloneState(): Promise<void> {
  try {
    const [sa, asr] = await Promise.all([
      sendBgMessage<{
        ok?: boolean;
        oauthSupported?: boolean;
        presets?: StandalonePresetView[];
        config?: { activeProviderId: string; activeModel: string; accounts: Record<string, StandaloneRedactedAccount> };
        pendingSync?: { highlights: number; vocab: number; clips: number; total: number };
        dictStats?: { coreCount: number; customCount: number; totalCount: number };
      }>({ type: "SIP_STANDALONE_CONFIG_GET" }),
      sendBgMessage<{
        ok?: boolean;
        presets?: CloudAsrPresetView[];
        activeProfileId?: string;
        profiles?: CloudAsrProfileView[];
      }>({ type: "SIP_CLOUD_ASR_CONFIG_GET" }),
    ]);
    if (sa?.ok && sa.config) {
      standaloneState = {
        oauthSupported: sa.oauthSupported !== false,
        presets: sa.presets ?? [],
        activeProviderId: sa.config.activeProviderId,
        activeModel: sa.config.activeModel,
        accounts: sa.config.accounts,
        pendingSync: sa.pendingSync ?? { highlights: 0, vocab: 0, clips: 0, total: 0 },
        dictStats: sa.dictStats ?? { coreCount: 0, customCount: 0, totalCount: 0 },
      };
    }
    if (asr?.ok) {
      cloudAsrState = {
        presets: asr.presets ?? [],
        activeProfileId: asr.activeProfileId ?? "",
        profiles: asr.profiles ?? [],
      };
    }
  } catch {
    // 忽略后台初始化竞态
  }
}

async function loadQuickPrompts(force = false): Promise<void> {
  if (quickPromptsBusy && !force) return;
  quickPromptsBusy = true;
  if (section === "prompts") render();
  try {
    const res = await sendBgMessage<QuickPromptsResponse>({ type: "SIP_QUICK_PROMPTS_GET", force });
    if (res?.ok && Array.isArray(res.prompts)) {
      quickPrompts = res.prompts;
      quickPromptsSynced = res.synced === true;
    }
  } catch {
    const local = await loadLocalQuickPromptsStore();
    if (local.hasStored) quickPrompts = local.items;
    quickPromptsSynced = false;
  } finally {
    quickPromptsBusy = false;
    if (section === "prompts") render();
  }
}

async function persistQuickPrompts(nextList: QuickPromptItem[], okTip?: string): Promise<QuickPromptsResponse | null> {
  try {
    const res = await sendBgMessage<QuickPromptsResponse>({
      type: "SIP_QUICK_PROMPTS_SAVE",
      prompts: nextList,
    });
    if (res?.ok) {
      quickPrompts = Array.isArray(res.prompts) ? res.prompts : nextList;
      quickPromptsSynced = res.synced === true;
      showSaved(okTip ?? (res.synced ? "已保存并同步到 Sip" : "已保存到本机，连上 Sip 后自动同步"), false);
      return res;
    }
    showSaved(res?.error || "保存失败", true);
    return res ?? null;
  } catch (e) {
    showSaved(e instanceof Error ? e.message : "保存失败", true);
    return null;
  }
}

async function loadAll(): Promise<void> {
  const [st, cfg] = await Promise.all([
    sendBgMessage<BridgeStatus>({ type: "SIP_STATUS", force: true }).catch(() => null),
    sendBgMessage<ExtSettings>({ type: "SIP_GET_SETTINGS" }).catch(() => null),
  ]);
  if (st) status = st;
  if (cfg) { settings = { ...DEFAULT_EXT_SETTINGS, ...cfg }; reading.update(settings); }
  const localQp = await loadLocalQuickPromptsStore();
  if (localQp.hasStored) quickPrompts = localQp.items;
  await Promise.all([loadStandaloneState(), refreshLiveCommands(), loadTtsSettings()]);
  render();
  void loadCatalog();
  void loadQuickPrompts(false);
  void refreshMicPermission();
  if (status.connected) void loadLocalVoiceCatalog();
}

function shortAsrName(presetId: string): string {
  const preset = cloudAsrState?.presets.find((p) => p.id === presetId);
  return (preset?.label || presetId).split(/[\s（(]/)[0] || presetId;
}

function cloudProfileLabel(p: CloudAsrProfileView): string {
  return p.name?.trim() || shortAsrName(p.provider);
}

function sectionHeader(title: string, sub: string): string {
  return `<div class="sec-head">
    <div>
      <h1>${escapeHtml(title)}</h1>
      <p class="sec-sub">${escapeHtml(sub)}</p>
    </div>
    <span id="saveBadge" class="save-badge ${saveMsg ? (saveErr ? "err" : "show") : ""}" role="status">${escapeHtml(saveMsg)}</span>
  </div>`;
}

function providerInitial(name: string): string {
  const clean = name.trim();
  return clean ? clean.slice(0, 1).toUpperCase() : "A";
}

function presetOf(id: string): StandalonePresetView | undefined {
  return standaloneState?.presets.find((p) => p.id === id);
}

const SHORTCUT_ROWS: ReadonlyArray<{
  id: ShortcutActionId;
  cmd?: string;
  name: string;
  desc: string;
}> = [
  { id: "toggle-bilingual", cmd: "toggle-bilingual", name: "翻译选区 / 整页双语", desc: "有选区直接翻译，无选区切换双语或原文" },
  { id: "ask-selection", cmd: "ask-selection", name: "引用选区 AI 问答", desc: "带入选中文本打开伴读 AI 助手" },
  { id: "open-companion", cmd: "open-companion", name: "打开 / 收起伴读侧栏", desc: "再次按下收起侧栏；有选区时同步引用" },
  { id: "clip-page", cmd: "clip-page", name: "一键剪藏网页", desc: "保存到 Sip 桌面精读库" },
  { id: "selection-translate", name: "键盘选区翻译", desc: "展开或收起选区翻译卡，适合用 Shift+方向键扩展选区" },
  { id: "open-spotlight", name: "检索知识库", desc: "展开或收起 Sip 跨模态知识库检索" },
];

function renderGeneral(): string {
  const customMap = settings.customShortcuts ?? {};
  const effectiveMap = resolveEffectiveShortcuts(customMap);
  const anyCustom = hasCustomShortcuts(customMap);
  const hasMissing = Boolean(
    !safariExtension() && liveCommands &&
      ["toggle-bilingual", "ask-selection", "open-companion", "clip-page"].some((id) => !liveCommands?.[id]),
  );
  const tkMap = normalizeTripleKeyMap(settings.tripleKeyMap);
  const tkSites = (settings.tripleKeyDisabledDomains ?? []).join("\n");
  const isMac = isMacPlatform();

  return `
    ${sectionHeader("连接与快捷键", "管理扩展与本机 Sip 桌面端的连接状态、快捷键与配置备份。")}
    <div class="group">
      <div class="group-title">本机 Sip 连接</div>
      <div class="items">
        <div class="item">
          <div class="item-info">
            <span class="item-label" style="display:inline-flex;align-items:center;gap:7px;">
              <span class="status-dot ${status.connected ? "ok" : "err"}"></span>
              ${status.connected ? "已连接本机 Sip 桌面端" : "未连接到本机 Sip"}
            </span>
            <span class="item-desc">回环地址：${escapeHtml(status.bridgeUrl || settings.bridgeUrl)}</span>
          </div>
          <div class="item-ctrl">
            <button type="button" class="btn ${status.connected ? "" : "btn-pri"}" id="btnPair" ${pairBusy ? "disabled" : ""}>
              ${pairBusy ? "连接中…" : status.connected ? "重新连接" : "一键连接本机 Sip"}
            </button>
            <button type="button" class="btn" id="btnTogglePairCode">连接码</button>
            ${
              status.connected
                ? ""
                : `<a class="btn" href="https://sip.qiaomu.ai/download/" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">下载客户端 ${cbIcon("arrowUpRight", 12)}</a>`
            }
          </div>
        </div>
        ${
          pairOpen
            ? `<div class="item col">
                <div class="item-desc">从 Sip 桌面端「设置 → 浏览器扩展」复制连接码并粘贴到此处：</div>
                <form id="pairForm" style="display:flex;gap:8px;width:100%;">
                  <input class="input" name="code" style="flex:1;" placeholder="sip://connect?url=...&token=..." />
                  <button type="submit" class="btn btn-pri">绑定</button>
                </form>
              </div>`
            : ""
        }
      </div>
    </div>

    <div class="group">
      <div class="group-head">
        <span class="group-title" id="shortcuts">组合快捷键</span>
        <button type="button" class="btn btn-sm" id="btnResetShortcuts" ${anyCustom ? "" : "disabled"}>
          ${cbIcon("rotateCcw", 12)}恢复默认
        </button>
      </div>
      <div class="items">
        ${SHORTCUT_ROWS.map((row) => {
          const isCustomized = row.id in customMap;
          const eff = effectiveMap[row.id];
          const displayKey = isCustomized
            ? eff
              ? formatShortcut(eff, isMac)
              : "已禁用"
            : row.cmd && liveCommands && liveCommands[row.cmd]
              ? liveCommands[row.cmd]
              : formatShortcut(eff, isMac);
          const isRec = recordingShortcut === row.id;
          return `<div class="item">
            <div class="item-info">
              <span class="item-label">${escapeHtml(row.name)}</span>
              <span class="item-desc">${escapeHtml(row.desc)}</span>
            </div>
            <div class="shortcut-ctrl">
              ${
                isRec
                  ? `<button type="button" class="kbd-btn recording" data-rec-shortcut="${row.id}" aria-live="polite">请按下组合键…</button>
                     <button type="button" class="btn btn-sm ${manualPickerOpen ? "active" : ""}" data-toggle-manual-picker>手动选键</button>
                     <button type="button" class="btn btn-sm" data-clear-shortcut="${row.id}">清空</button>
                     <button type="button" class="btn btn-sm" data-cancel-rec>取消</button>`
                  : `${
                      isCustomized
                        ? `<button type="button" class="qp-icon-btn" data-reset-one-shortcut="${row.id}" data-tip="恢复默认" aria-label="恢复默认">${cbIcon("rotateCcw", 12)}</button>`
                        : ""
                    }
                    <button type="button" class="kbd-btn ${eff ? "" : "disabled-key"}" data-rec-shortcut="${row.id}" data-tip="点击修改快捷键">${escapeHtml(displayKey || "未绑定")}</button>`
              }
            </div>
          </div>${
            isRec && manualPickerOpen
              ? `<div class="shortcut-manual-row">
                  <div class="mod-pills" role="group" aria-label="修饰键">
                    ${(isMac
                      ? ([
                          ["mod", "⌘"],
                          ["ctrl", "⌃"],
                          ["alt", "⌥"],
                          ["shift", "⇧"],
                        ] as const)
                      : ([
                          ["mod", "Ctrl"],
                          ["alt", "Alt"],
                          ["shift", "Shift"],
                        ] as const)
                    )
                      .map(
                        ([key, label]) =>
                          `<button type="button" class="mod-pill ${manualMods[key] ? "active" : ""}" data-mod="${key}" aria-pressed="${manualMods[key] ? "true" : "false"}">${label}</button>`,
                      )
                      .join("")}
                  </div>
                  <span class="shortcut-plus">+</span>
                  <select class="select select-sm" id="manualKeySelect" aria-label="选择主键">
                    ${SHORTCUT_KEY_CHOICES.map(
                      (c) => `<option value="${c.code}" ${manualCode === c.code ? "selected" : ""}>${escapeHtml(c.label)}</option>`,
                    ).join("")}
                  </select>
                  <button type="button" class="btn btn-sm btn-pri" id="btnApplyManualShortcut">应用</button>
                </div>`
              : ""
          }`;
        }).join("")}
        ${
          shortcutError
            ? `<div class="item col" style="padding-top:0;border-top:none;">
                <div class="tk-error" role="alert">${escapeHtml(shortcutError)}</div>
              </div>`
            : ""
        }
        <div class="item col">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;flex-wrap:wrap;">
            <div class="item-info">
              <span class="item-label">${hasMissing ? "部分浏览器命令未绑定" : "快捷键说明"}</span>
              <span class="item-desc">${safariExtension() ? "点击上方按键即可修改。网页内立即生效。Safari 占用组合键时可用「手动选键」。" : "修改后在网页内立即生效。前 4 项全局命令若要停用旧快捷键，请在 Chrome 快捷键页清空。"}</span>
            </div>
            ${safariExtension() ? "" : `<button type="button" class="btn ${hasMissing ? "btn-pri" : ""}" id="btnShortcuts">Chrome 快捷键页 ${cbIcon("arrowUpRight", 12)}</button>`}
          </div>
        </div>
      </div>
    </div>

    <div class="group">
      <div class="group-title">三连击快捷键（默认关闭 · 可自定义）</div>
      <div class="items">
        <div class="item">
          <div class="item-info">
            <span class="item-label">在网页上连按 3 次字母</span>
            <span class="item-desc">默认 ttt 译选区/双语、bbb 伴读、sss 剪藏、hhh 生词高亮，已避开乔木剪藏默认的 a / e / q / i。在输入框打字与输入法组字时自动忽略。</span>
          </div>
          <input type="checkbox" class="toggle" data-toggle="tripleKeyEnabled" ${settings.tripleKeyEnabled ? "checked" : ""} />
        </div>
        <div class="item col">
          <div class="item-info">
            <span class="item-label">每个动作对应的字母</span>
            <span class="item-desc">填一个英文字母或数字，留空可单独关闭该动作，修改后即时生效。</span>
          </div>
          <div class="tk-fields">
            ${TRIPLE_COMMANDS.map(
              (cmd) => `<label class="tk-field"><span>${escapeHtml(TRIPLE_KEY_LABELS[cmd])}</span><input type="text" maxlength="1" autocomplete="off" spellcheck="false" data-tk-cmd="${cmd}" value="${escapeHtml(tkMap[cmd])}" /></label>`,
            ).join("")}
            <button type="button" class="btn" id="btnTripleKeyReset">恢复默认</button>
          </div>
          ${tripleKeyError ? `<div class="tk-error" role="alert">${escapeHtml(tripleKeyError)}</div>` : ""}
        </div>
        <div class="item col">
          <details class="opt-details" style="width:100%;">
            <summary>在某些网站上不要触发三连击</summary>
            <div style="display:flex;flex-direction:column;gap:8px;padding-top:8px;">
              <span class="item-desc">每行一个域名，如 mail.google.com，子域名会一并关闭。</span>
              <textarea class="textarea" id="tripleKeySites" rows="3" spellcheck="false" placeholder="mail.google.com&#10;github.com">${escapeHtml(tkSites)}</textarea>
            </div>
          </details>
        </div>
      </div>
    </div>

    <div class="group">
      <div class="group-title">备份与重置</div>
      <div class="items">
        <div class="item">
          <div class="item-info">
            <span class="item-label">导出全部设置</span>
            <span class="item-desc">将当前扩展偏好保存为 JSON 文件（不含本机令牌）。</span>
          </div>
          <button type="button" class="btn" id="btnExport">${cbIcon("download", 13)}导出 JSON</button>
        </div>
        <div class="item">
          <div class="item-info">
            <span class="item-label">导入设置备份</span>
            <span class="item-desc">从先前导出的 JSON 文件一键恢复全部偏好。</span>
          </div>
          <div class="item-ctrl">
            <input type="file" id="importFile" accept=".json,application/json" hidden />
            <button type="button" class="btn" id="btnImport">选择备份文件…</button>
          </div>
        </div>
        <div class="item">
          <div class="item-info">
            <span class="item-label">恢复默认设置</span>
            <span class="item-desc">保留本机连接凭据，其余外观与阅读偏好恢复为初始默认。</span>
          </div>
          <button type="button" class="btn btn-danger ${resetArmed ? "armed" : ""}" id="btnReset">
            ${resetArmed ? "再次点击确认恢复" : "恢复默认"}
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderDomainGroup(
  title: string,
  desc: string,
  listKey: "autoBilingualDomains" | "disabledDomains" | "hiddenPillDomains",
  placeholder: string,
): string {
  const list = settings[listKey] ?? [];
  return `<div class="group">
    <div class="group-title">${escapeHtml(title)}（${list.length}）</div>
    <div class="items">
      <div class="item col">
        <div class="item-desc">${escapeHtml(desc)}</div>
        <form class="domain-form" data-list="${listKey}" style="display:flex;gap:8px;">
          <input class="input" name="host" style="flex:1;" placeholder="${escapeHtml(placeholder)}" />
          <button type="submit" class="btn">添加</button>
        </form>
        ${
          list.length
            ? `<div class="chip-list">${list
                .map(
                  (d) => `<span class="domain-chip">${escapeHtml(d)}<button type="button" data-rm-domain="${escapeHtml(d)}" data-list="${listKey}" aria-label="移除 ${escapeHtml(d)}">×</button></span>`,
                )
                .join("")}</div>`
            : `<div class="item-desc" style="color:var(--muted-2);">暂无站点规则</div>`
        }
      </div>
    </div>
  </div>`;
}

function renderSites(): string {
  return `
    ${sectionHeader("网站规则", "按域名控制总是翻译、停用与悬浮球显隐。")}
    ${renderDomainGroup("总是自动翻译", "访问这些域名（含子域名）时自动翻译为双语对照。", "autoBilingualDomains", "例如：news.ycombinator.com")}
    ${renderDomainGroup("在此类网站停用 Sip", "在这些站点上完全关闭翻译、划词与悬浮球。", "disabledDomains", "例如：mail.google.com")}
    ${renderDomainGroup("隐藏右侧悬浮球", "在这些站点上隐藏网页侧边的悬浮球入口。", "hiddenPillDomains", "例如：github.com")}
  `;
}

interface UnifiedProviderChoice {
  id: string;
  name: string;
  kind: "cli" | "sip-cloud" | "standalone";
  defaultModel: string;
  models: string[];
  efforts: string[];
  modelEfforts?: Record<string, string[]>;
}

function buildUnifiedProviderChoices(): UnifiedProviderChoice[] {
  const out: UnifiedProviderChoice[] = [];
  const seen = new Set<string>();
  if (catalog?.ok && status.connected) {
    for (const ag of catalog.localAgents ?? []) {
      seen.add(ag.id);
      const cleanName = ag.name.replace(/（.*?）/g, "").trim() || ag.name;
      out.push({
        id: ag.id,
        name: `${cleanName}（本机 CLI）`,
        kind: "cli",
        defaultModel: ag.models?.[0] || "",
        models: Array.from(new Set(ag.models ?? [])),
        efforts: Array.from(new Set(ag.efforts ?? [])),
      });
    }
    for (const p of catalog.providers ?? []) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      const cleanName = p.name.replace(/（.*?）/g, "").trim() || p.name;
      out.push({
        id: p.id,
        name: `${cleanName}（Sip）`,
        kind: "sip-cloud",
        defaultModel: p.model || "",
        models: Array.from(new Set([p.model, ...(p.models ?? [])].filter(Boolean))),
        efforts: [],
        modelEfforts: p.modelEfforts,
      });
    }
  }
  if (standaloneState) {
    for (const preset of standaloneState.presets) {
      const acc = standaloneState.accounts[preset.id];
      if (!acc?.usable || seen.has(preset.id)) continue;
      seen.add(preset.id);
      out.push({
        id: preset.id,
        name: acc.name || preset.name,
        kind: "standalone",
        defaultModel: acc.model || preset.defaultModel,
        models: Array.from(
          new Set(
            [acc.model || "", ...(acc.fetchedModels ?? []), ...preset.models.map((m) => m.id)].filter(Boolean),
          ),
        ),
        efforts: [],
      });
    }
  }
  return out;
}

function getEffectiveDefaultSummary(choices: UnifiedProviderChoice[]): { label: string; sub: string } {
  const defRoute = settings.aiScenarios?.default;
  if (defRoute?.providerId) {
    const found = choices.find((c) => c.id === defRoute.providerId);
    const model = defRoute.model || found?.defaultModel || "";
    return {
      label: found ? found.name : defRoute.providerId,
      sub: model ? model.split("/").pop() || model : "默认模型",
    };
  }
  if (status.connected && catalog?.ok && catalog.defaultProvider) {
    const found = choices.find((c) => c.id === catalog!.defaultProvider);
    return {
      label: found?.name || catalog.defaultProvider,
      sub: (catalog.defaultModel || "").split("/").pop() || "跟随本机 Sip 默认",
    };
  }
  if (standaloneState?.activeProviderId) {
    const acc = standaloneState.accounts[standaloneState.activeProviderId];
    if (acc?.usable) {
      return {
        label: acc.name,
        sub: acc.model || "默认模型",
      };
    }
  }
  return { label: "尚未配置默认模型", sub: status.connected ? "点击右上角同步本机 Sip" : "点击下方添加服务商或连接 Sip" };
}

function renderCompanion(): string {
  const choices = buildUnifiedProviderChoices();
  const defSummary = getEffectiveDefaultSummary(choices);
  const subTabs: Array<[CompanionSubTab, string]> = [
    ["engines", "模型与 CLI"],
    ["scenarios", "按场景分配"],
    ["style", "角色与排版"],
  ];

  let body = "";
  if (companionTab === "engines") {
    const cliChoices = choices.filter((c) => c.kind === "cli");
    const sipCloudChoices = choices.filter((c) => c.kind === "sip-cloud");
    const configuredStandalone = standaloneState
      ? Object.values(standaloneState.accounts).filter((a) => a.usable || a.hasApiKey || a.hasOAuth)
      : [];
    const curDefaultId = settings.aiScenarios?.default?.providerId || standaloneState?.activeProviderId || "";

    body = `
      <div class="group">
        <div class="group-head">
          <span class="group-title">本机 CLI Agent（复用 Sip 桌面端）</span>
        </div>
        <div class="items">
          ${
            status.connected && cliChoices.length
              ? cliChoices
                  .map((c) => {
                    const isDefault = curDefaultId === c.id;
                    const curModel = settings.aiScenarios?.default?.providerId === c.id
                      ? settings.aiScenarios.default.model || c.defaultModel
                      : c.defaultModel;
                    return `<div class="cfg-row" style="cursor:default;">
                      <span class="cfg-icon">${cbIcon("terminal", 14)}</span>
                      <div class="cfg-info">
                        <span class="cfg-name">${escapeHtml(c.name)} ${isDefault ? '<span class="badge-soft ok">当前默认</span>' : ""}</span>
                        <span class="cfg-sub">${escapeHtml(curModel || "CLI 默认模型")} · 直接复用本机登录订阅</span>
                      </div>
                      <div class="cfg-actions">
                        <button type="button" class="btn ${isDefault ? "" : "btn-pri"}" data-set-default-prov="${escapeHtml(c.id)}" data-set-default-model="${escapeHtml(curModel)}" ${isDefault ? "disabled" : ""}>
                          ${isDefault ? "已默认" : "设为默认"}
                        </button>
                      </div>
                    </div>`;
                  })
                  .join("")
              : `<div class="item">
                  <div class="item-info">
                    <span class="item-label">${status.connected ? "暂未检测到可用本机 CLI Agent" : "连接 Sip 桌面端即可复用 AGY / Claude / Codex"}</span>
                    <span class="item-desc">${status.connected ? "请在 Sip 桌面端「设置 → AI 模型」中安装或启用 CLI Agent，然后点击右上角同步。" : "受浏览器沙盒限制，个人订阅 CLI（含 AGY）由本机 Sip 桌面端统一桥接。"}</span>
                  </div>
                  ${!status.connected ? `<button type="button" class="btn" id="btnGoConnect">去连接 Sip</button>` : ""}
                </div>`
          }
        </div>
      </div>

      <div class="group">
        <div class="group-head">
          <span class="group-title">已配置服务商与账号</span>
          <button type="button" class="btn btn-pri" id="btnOpenProviderPicker">＋ 添加服务商</button>
        </div>
        <div class="items">
          ${
            configuredStandalone.length === 0 && sipCloudChoices.length === 0
              ? `<div class="cfg-empty">
                  <span>还没有单独添加扩展模型。平时推荐直接连接本机 Sip；未开 Sip 时也可以点选常用入口快速配置。</span>
                  <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    ${standaloneState?.oauthSupported ? `<button type="button" class="btn btn-pri" data-open-provider="chatgpt">ChatGPT 一键登录</button>` : ""}
                    <button type="button" class="btn" data-open-provider="deepseek">配置 DeepSeek</button>
                    <button type="button" class="btn" data-open-provider="google-gemini">配置 Gemini API</button>
                  </div>
                </div>`
              : `${sipCloudChoices
                  .map((c) => {
                    const isDefault = curDefaultId === c.id;
                    return `<div class="cfg-row" style="cursor:default;">
                      <span class="cfg-icon">${escapeHtml(providerInitial(c.name))}</span>
                      <div class="cfg-info">
                        <span class="cfg-name">${escapeHtml(c.name)} <span class="badge-soft">复用 Sip</span> ${isDefault ? '<span class="badge-soft ok">当前默认</span>' : ""}</span>
                        <span class="cfg-sub">${escapeHtml(c.defaultModel || "默认模型")} · 密钥保存在 Sip 桌面端</span>
                      </div>
                      <div class="cfg-actions">
                        <button type="button" class="btn" data-set-default-prov="${escapeHtml(c.id)}" data-set-default-model="${escapeHtml(c.defaultModel)}" ${isDefault ? "disabled" : ""}>
                          ${isDefault ? "已默认" : "设为默认"}
                        </button>
                      </div>
                    </div>`;
                  })
                  .join("")}
                ${configuredStandalone
                  .map((acc) => {
                    const isDefault = curDefaultId === acc.id;
                    const fetchedCnt = acc.fetchedModels?.length ?? 0;
                    const desc = acc.hasOAuth
                      ? `${acc.oauthEmail || "已授权登录"} · ${acc.model || "默认模型"}`
                      : `${acc.model || "未选模型"}${fetchedCnt ? ` · 已拉取 ${fetchedCnt} 个模型` : ""}`;
                    return `<div class="cfg-row" data-open-provider="${escapeHtml(acc.id)}" role="button" tabindex="0">
                      <span class="cfg-icon">${escapeHtml(providerInitial(acc.name))}</span>
                      <div class="cfg-info">
                        <span class="cfg-name">${escapeHtml(acc.name)} ${isDefault ? '<span class="badge-soft ok">当前默认</span>' : ""}</span>
                        <span class="cfg-sub">${escapeHtml(desc)}</span>
                      </div>
                      <div class="cfg-actions">
                        <span class="status-dot ${acc.usable ? "ok" : "err"}"></span>
                        <span class="btn" style="height:28px;padding:0 10px;font-size:11.5px;">配置</span>
                      </div>
                    </div>`;
                  })
                  .join("")}`
          }
        </div>
      </div>
    `;
  } else if (companionTab === "scenarios") {
    const scenarios = settings.aiScenarios ?? {};
    const defRoute = scenarios.default ?? {};
    const defProvId = defRoute.providerId || standaloneState?.activeProviderId || (catalog?.ok ? catalog.defaultProvider : "") || "";

    body = `
      <div class="group">
        <div class="group-head">
          <span class="group-title">按场景分配模型</span>
        </div>
        <div class="items">
          ${SCENARIO_ROWS.map((row) => {
            const isDef = row.id === "default";
            const route: AiScenarioRoute = scenarios[row.id] ?? {};
            const rawProv = route.providerId ?? "";
            const isFree = row.allowFree && rawProv === "__free__";
            const effProvId = isDef ? defProvId : rawProv || defProvId;
            const effProv = choices.find((c) => c.id === effProvId);
            const rawModel = route.model ?? "";
            const modelPool = effProv
              ? Array.from(new Set([effProv.defaultModel, ...effProv.models, rawModel].filter(Boolean)))
              : rawModel
                ? [rawModel]
                : [];
            const efforts =
              effProv?.efforts?.length
                ? effProv.efforts
                : effProv?.modelEfforts?.[rawModel || effProv.defaultModel] ?? [];

            return `<div class="scenario-row" data-scenario-row="${row.id}">
              <div class="scenario-meta">
                <span class="scenario-title">${escapeHtml(row.title)}</span>
                <span class="scenario-desc">${escapeHtml(row.desc)}</span>
              </div>
              <select class="select" data-sc-prov="${row.id}" aria-label="${escapeHtml(row.title)} 服务商">
                ${isDef ? `<option value="" ${!rawProv ? "selected" : ""}>自动选择（跟随 Sip / 独立默认）</option>` : `<option value="" ${!rawProv ? "selected" : ""}>跟随全局默认</option>`}
                ${row.allowFree ? `<option value="__free__" ${isFree ? "selected" : ""}>免费翻译（免 Key）</option>` : ""}
                ${choices
                  .map(
                    (c) => `<option value="${escapeHtml(c.id)}" ${rawProv === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`,
                  )
                  .join("")}
              </select>
              <select class="select" data-sc-model="${row.id}" aria-label="${escapeHtml(row.title)} 模型" ${isFree ? "disabled" : ""}>
                <option value="" ${!rawModel ? "selected" : ""}>${isFree ? "免模型配置" : effProv?.defaultModel ? `默认（${escapeHtml(effProv.defaultModel.split("/").pop() || effProv.defaultModel)}）` : "跟随默认"}</option>
                ${
                  isFree
                    ? ""
                    : modelPool
                        .map(
                          (m) => `<option value="${escapeHtml(m)}" ${rawModel === m ? "selected" : ""}>${escapeHtml(m.split("/").pop() || m)}</option>`,
                        )
                        .join("")
                }
              </select>
              ${
                efforts.length > 0 && !isFree
                  ? `<select class="select" data-sc-effort="${row.id}" style="width:92px;" aria-label="${escapeHtml(row.title)} 推理档位">
                      <option value="" ${!route.effort ? "selected" : ""}>默认档</option>
                      ${efforts.map((ef) => `<option value="${escapeHtml(ef)}" ${route.effort === ef ? "selected" : ""}>${escapeHtml(formatEffortShort(ef))}</option>`).join("")}
                    </select>`
                  : `<span></span>`
              }
            </div>`;
          }).join("")}
        </div>
      </div>
    `;
  } else {
    const curPersona = settings.companionPersonaId || catalog?.activePersonaId || "shiba-editor";
    const personas = resolveCompanionPersonas(catalog);
    const gpOn = settings.companionGlobalPromptOn !== false;
    body = `
      <div class="group">
        <div class="group-title">默认助理角色</div>
        <div class="items">
          <div class="item col">
            <div class="item-desc">内置 3 位核心助理；连接 Sip 桌面端后自动同步自定义角色。</div>
            <div class="persona-grid">
              ${personas
                .map((p) => {
                  const src = personaAvatarSrc(p);
                  return `<button type="button" class="persona-card ${curPersona === p.id ? "active" : ""}" data-persona="${escapeHtml(p.id)}">
                    ${src ? `<img src="${escapeHtml(src)}" alt="" />` : `<span class="persona-fallback">${escapeHtml(p.initial)}</span>`}
                    <span class="persona-meta">
                      <span class="persona-name">${escapeHtml(p.name)}${p.isCustom ? ` <small style="font-weight:500;color:var(--muted);font-size:10px;">自定义</small>` : ""}</span>
                      <span class="persona-tag">${escapeHtml(p.tag)}</span>
                    </span>
                  </button>`;
                })
                .join("")}
            </div>
          </div>
        </div>
      </div>

      <div class="group">
        <div class="group-title">对话字体与排版</div>
        <div class="items"><div class="item col cr-options">${readingControls(true)}</div></div>
      </div>

      <div class="group">
        <div class="group-title">全局指令</div>
        <div class="items">
          <div class="item">
            <div class="item-info">
              <span class="item-label">启用全局系统指令</span>
              <span class="item-desc">每次伴读提问都会自动附带下方偏好说明。</span>
            </div>
            <input type="checkbox" class="toggle" data-toggle="companionGlobalPromptOn" ${gpOn ? "checked" : ""} />
          </div>
          <div class="item col">
            <textarea class="textarea" id="globalPromptTa" placeholder="例如：默认用简洁大白话作答，先给结论再给依据。">${escapeHtml(settings.companionGlobalPrompt || "")}</textarea>
          </div>
        </div>
      </div>

      ${
        standaloneState
          ? `<div class="group">
              <div class="group-title">离线词典与同步</div>
              <div class="items">
                <div class="item">
                  <div class="item-info">
                    <span class="item-label">扩展内置离线词典 · ${standaloneState.dictStats.totalCount} 词条</span>
                    <span class="item-desc">待同步至 Sip：${standaloneState.pendingSync.highlights} 条划线 · ${standaloneState.pendingSync.vocab} 个生词 · ${standaloneState.pendingSync.clips} 篇剪藏</span>
                  </div>
                  <button type="button" class="btn" id="btnOfflineSync" ${syncBusy || !status.connected ? "disabled" : ""}>
                    ${syncBusy ? "同步中…" : status.connected ? "立即同步到 Sip" : "连接 Sip 后可同步"}
                  </button>
                </div>
              </div>
            </div>`
          : ""
      }
    `;
  }

  return `
    ${sectionHeader("AI 伴读助手", "优先复用本机 Sip 的 CLI Agent 与服务商；未连接 Sip 时可按需添加独立账号与模型。")}
    <div class="overview-bar">
      <div class="overview-main">
        <span class="overview-label">当前全局默认</span>
        <span class="overview-value">
          <span class="status-dot ${status.connected || standaloneState?.activeProviderId ? "ok" : "err"}"></span>
          <span>${escapeHtml(defSummary.label)}</span>
          <span class="badge-soft">${escapeHtml(defSummary.sub)}</span>
        </span>
      </div>
      <button type="button" class="btn" id="btnSyncCatalog" ${catalogLoading ? "disabled" : ""}>
        ${catalogLoading ? "同步中…" : `${cbIcon("refresh", 13)}同步本机 Sip`}
      </button>
    </div>
    ${
      oauthManualHint
        ? `<div class="items" style="padding:12px 16px;">
            <div style="display:flex;flex-direction:column;gap:8px;">
              <span class="item-desc">${escapeHtml(oauthManualHint)}</span>
              <form id="oauthManualForm" style="display:flex;gap:8px;width:100%;">
                <input class="input" name="callbackUrl" style="flex:1;" placeholder="如未自动跳回，粘贴 http://127.0.0.1:1455/auth/callback?... 地址" />
                <button type="submit" class="btn">完成授权</button>
              </form>
            </div>
          </div>`
        : ""
    }
    <div class="seg" role="tablist" aria-label="AI 设置分组" style="align-self:flex-start;">
      ${subTabs
        .map(
          ([id, lbl]) => `<button type="button" role="tab" aria-selected="${companionTab === id}" class="seg-btn ${companionTab === id ? "active" : ""}" data-companion-tab="${id}">${lbl}</button>`,
        )
        .join("")}
    </div>
    ${body}
  `;
}

function renderTranslation(): string {
  const engines: Array<[TranslateEngine, string]> = [
    ["auto", "智能"],
    ["ai", "AI"],
    ["google", "Google"],
    ["microsoft", "微软"],
    ["bilibili", "B站"],
  ];
  const personas: Array<[TranslatePersona, string]> = [
    ["standard", "标准"],
    ["tech", "技术"],
    ["academic", "学术"],
    ["qiaomu", "乔木"],
  ];
  const styles: Array<[BilingualStyle, string]> = [
    ["subtle", "柔和"],
    ["tint", "淡底"],
    ["underline", "下划线"],
    ["blur", "模糊背诵"],
  ];
  const selEngine = settings.selectionTranslateEngine;
  const glossary = settings.glossary ?? [];

  return `
    ${sectionHeader("翻译与划词", "控制双语排版样式、划词操作条、默认引擎与专属术语表。")}
    <div class="group">
      <div class="group-title">双语阅读</div>
      <div class="items">
        <div class="item">
          <div class="item-info"><span class="item-label">显示模式</span><span class="item-desc">双语对照保留原文；仅看译文更接近母语阅读。</span></div>
          <div class="seg">
            <button type="button" class="seg-btn ${settings.bilingualDisplayMode === "bilingual" ? "active" : ""}" data-dismode="bilingual">双语对照</button>
            <button type="button" class="seg-btn ${settings.bilingualDisplayMode === "translation-only" ? "active" : ""}" data-dismode="translation-only">仅看译文</button>
          </div>
        </div>
        <div class="item">
          <div class="item-info"><span class="item-label">译文样式</span><span class="item-desc">鼠标悬停模糊译文可临时显形，适合精读训练。</span></div>
          <div class="seg">
            ${styles.map(([id, lbl]) => `<button type="button" class="seg-btn ${settings.bilingualStyle === id ? "active" : ""}" data-style="${id}">${lbl}</button>`).join("")}
          </div>
        </div>
        <div class="item col">
          <div class="preview-box">
            <div>Good tools fade into the background so reading stays effortless.</div>
            <div class="preview-zh ${settings.bilingualStyle}">好工具会自然退到幕后，让阅读本身保持轻松专注。</div>
          </div>
        </div>
      </div>
    </div>

    <div class="group">
      <div class="group-title">翻译引擎</div>
      <div class="items">
        <div class="item">
          <div class="item-info"><span class="item-label">网页翻译引擎</span><span class="item-desc">智能模式自动在本地 Sip 与可用译源间优选。</span></div>
          <div class="seg">
            ${engines.map(([id, lbl]) => `<button type="button" class="seg-btn ${settings.translateEngine === id ? "active" : ""}" data-engine="${id}">${lbl}</button>`).join("")}
          </div>
        </div>
        <div class="item">
          <div class="item-info"><span class="item-label">划词默认引擎</span><span class="item-desc">单独控制选词弹窗使用的翻译来源。</span></div>
          <select class="select" id="selEngineSelect">
            <option value="" ${selEngine === null ? "selected" : ""}>跟随网页引擎</option>
            ${engines.map(([id, lbl]) => `<option value="${id}" ${selEngine === id ? "selected" : ""}>${lbl}</option>`).join("")}
          </select>
        </div>
        <div class="item">
          <div class="item-info"><span class="item-label">AI 翻译风格</span><span class="item-desc">仅在使用 AI 引擎精译时生效。</span></div>
          <div class="seg">
            ${personas.map(([id, lbl]) => `<button type="button" class="seg-btn ${settings.translatePersona === id ? "active" : ""}" data-tpersona="${id}">${lbl}</button>`).join("")}
          </div>
        </div>
      </div>
    </div>

    <div class="group">
      <div class="group-title">快捷交互</div>
      <div class="items">
        <div class="item">
          <div class="item-info">
            <span class="item-label">划词操作条</span>
            <span class="item-desc">默认关闭；开启操作条后选中文本先显示自定义快捷按钮，点击再执行。</span>
          </div>
          <div class="seg">
            <button type="button" class="seg-btn ${settings.selectionActionMode === "off" ? "active" : ""}" data-selmode="off">关闭</button>
            <button type="button" class="seg-btn ${settings.selectionActionMode === "toolbar" ? "active" : ""}" data-selmode="toolbar">操作条</button>
            <button type="button" class="seg-btn ${settings.selectionActionMode === "instant" ? "active" : ""}" data-selmode="instant">即刻翻译</button>
          </div>
        </div>
        <div class="item col">
          <div class="item-info">
            <span class="item-label">操作条显示按钮</span>
            <span class="item-desc">自由挑选要在划词操作条上出现的动作（至少保留 1 个）。</span>
          </div>
          <div class="seg" style="flex-wrap:wrap;gap:4px;">
            ${(() => {
              const chosen = new Set(normalizeSelectionToolbarItems(settings.selectionToolbarItems));
              return SELECTION_TOOLBAR_CATALOG.map(
                (it) =>
                  `<button type="button" class="seg-btn ${chosen.has(it.id) ? "active" : ""}" data-toolbar-item="${it.id}" aria-pressed="${chosen.has(it.id)}">${escapeHtml(it.label)}</button>`,
              ).join("");
            })()}
          </div>
        </div>
        <div class="item">
          <div class="item-info"><span class="item-label">Shift 悬停译段</span><span class="item-desc">鼠标移到任意段落轻按 Shift 即刻翻译该段。</span></div>
          <input type="checkbox" class="toggle" data-toggle="shiftHoverParagraph" ${settings.shiftHoverParagraph ? "checked" : ""} />
        </div>
        <div class="item">
          <div class="item-info"><span class="item-label">Option 悬停查词</span><span class="item-desc">按住 Option 移到英文单词立即弹出语境词卡。</span></div>
          <input type="checkbox" class="toggle" id="togHoverMod" ${settings.hoverModifier !== "off" ? "checked" : ""} />
        </div>
        <div class="item">
          <div class="item-info"><span class="item-label">图片悬停翻译</span><span class="item-desc">在网页图片旁提供一键 OCR 翻译解读入口。</span></div>
          <input type="checkbox" class="toggle" data-toggle="imageTranslateHover" ${settings.imageTranslateHover ? "checked" : ""} />
        </div>
        <div class="item">
          <div class="item-info"><span class="item-label">三连空格输入翻译</span><span class="item-desc">在输入框连按 3 次空格快速把中文译为英文。</span></div>
          <input type="checkbox" class="toggle" data-toggle="inputTranslateEnabled" ${settings.inputTranslateEnabled ? "checked" : ""} />
        </div>
        <div class="item">
          <div class="item-info"><span class="item-label">离线字典回退</span><span class="item-desc">Sip 桌面端未开启时尝试使用轻量离线词典兜底。</span></div>
          <input type="checkbox" class="toggle" data-toggle="offlineFallbackEnabled" ${settings.offlineFallbackEnabled ? "checked" : ""} />
        </div>
      </div>
    </div>

    <div class="group">
      <div class="group-title">专属术语表（${glossary.length}）</div>
      <div class="items">
        <div class="item col">
          <div class="item-desc">固定专业名词译法，确保全文翻译一致。</div>
          <form id="glossaryForm" style="display:flex;gap:8px;flex-wrap:wrap;">
            <input class="input" name="src" placeholder="原文术语（如 context）" style="flex:1;min-width:140px;" />
            <input class="input" name="dst" placeholder="固定译法（如 上下文）" style="flex:1;min-width:140px;" />
            <button type="submit" class="btn">添加术语</button>
          </form>
          ${
            glossary.length
              ? `<div class="chip-list">${glossary
                  .map(
                    (g, i) => `<span class="domain-chip">${escapeHtml(g.source)} → ${escapeHtml(g.target)}<button type="button" data-rm-glossary="${i}" aria-label="移除术语">×</button></span>`,
                  )
                  .join("")}</div>`
              : `<div class="item-desc" style="color:var(--muted-2);">尚未添加自定义术语</div>`
          }
        </div>
      </div>
    </div>
  `;
}

function renderLearning(): string {
  const stats = status.vocabStats;
  const levels: Array<[EnglishLevel, string]> = [
    ["off", "关"],
    ["gaokao", "高考"],
    ["cet4", "四级"],
    ["cet6", "六级"],
    ["kaoyan", "考研"],
    ["toefl_ielts", "托福"],
    ["gre", "GRE"],
  ];
  return `
    ${sectionHeader("英语与网页工具", "配置生词高亮、难词标注等级、网页划线恢复与侧边悬浮球。")}
    <div class="stats-grid">
      <div class="stat-card"><span class="stat-val">${stats?.total ?? 0}</span><span class="stat-lbl">生词本总词数</span></div>
      <div class="stat-card"><span class="stat-val">${stats?.dueCount ?? 0}</span><span class="stat-lbl">待复习</span></div>
      <div class="stat-card"><span class="stat-val">${stats?.masteredCount ?? 0}</span><span class="stat-lbl">已掌握</span></div>
    </div>
    <div class="group">
      <div class="group-title">英语难词标注</div>
      <div class="items">
        <div class="item col">
          <div class="item-info"><span class="item-label">目标词汇等级</span><span class="item-desc">自动识别高于此级别的英文难词并在网页内轻量提示。</span></div>
          <div class="seg" style="flex-wrap:wrap;">
            ${levels.map(([id, lbl]) => `<button type="button" class="seg-btn ${settings.englishLevel === id ? "active" : ""}" data-level="${id}">${lbl}</button>`).join("")}
          </div>
        </div>
        <div class="item">
          <div class="item-info"><span class="item-label">难词呈现方式</span><span class="item-desc">行内释义直接在词后注小字；仅高亮保持排版紧凑。</span></div>
          <div class="seg">
            ${([["inline", "行内释义"], ["highlight", "仅高亮"]] as Array<[DifficultMode, string]>)
              .map(([id, lbl]) => `<button type="button" class="seg-btn ${settings.difficultMode === id ? "active" : ""}" data-dmode="${id}">${lbl}</button>`)
              .join("")}
          </div>
        </div>
      </div>
    </div>
    <div class="group">
      <div class="group-title">网页阅读工具</div>
      <div class="items">
        <div class="item">
          <div class="item-info"><span class="item-label">高亮生词本</span><span class="item-desc">重访任意英文网页自动标注已收藏的生词。</span></div>
          <input type="checkbox" class="toggle" data-toggle="vocabHighlightEnabled" ${settings.vocabHighlightEnabled ? "checked" : ""} />
        </div>
        <div class="item">
          <div class="item-info">
            <span class="item-label">生词高亮样式</span>
            <span class="item-desc">默认克制细下划线，不遮挡大标题与正文排版；保存后即时生效。</span>
          </div>
          <div class="seg">
            ${([
              ["underline", "下划线"],
              ["tint", "柔和淡底"],
              ["wavy", "波浪强调"],
            ] as Array<[VocabHighlightStyle, string]>)
              .map(([id, lbl]) => {
                const curStyle = normalizeVocabHighlightStyle(settings.vocabHighlightStyle);
                return `<button type="button" class="seg-btn ${curStyle === id ? "active" : ""}" data-vocab-style="${id}">${lbl}</button>`;
              })
              .join("")}
          </div>
        </div>
        <div class="item">
          <div class="item-info"><span class="item-label">恢复网页划线</span><span class="item-desc">重新打开已读文章时自动还原多色划线与批注。</span></div>
          <input type="checkbox" class="toggle" data-toggle="webHighlightsEnabled" ${settings.webHighlightsEnabled ? "checked" : ""} />
        </div>
        <div class="item">
          <div class="item-info"><span class="item-label">显示网页悬浮球</span><span class="item-desc">在网页右侧显示可拖动的 Sip 快捷入口。</span></div>
          <input type="checkbox" class="toggle" data-toggle="showFloatingPill" ${settings.showFloatingPill ? "checked" : ""} />
        </div>
      </div>
    </div>
  `;
}

function renderMedia(): string {
  const scale = settings.youtubeFontScale ?? 1;
  const voiceMode = settings.voiceInput === "browser" ? "browser" : "local";
  const curAsrDefault = settings.asrDefault || "local:auto";
  const localModels = localVoiceCatalog?.asr ?? [];
  const installedLocal = localModels.filter((m) => m.installed);
  const cloudProfiles = cloudAsrState?.profiles ?? [];
  const activeLocalDl = localVoiceCatalog?.downloads.find((d) => !d.done && d.id.startsWith("model:"));

  const asrOptions: Array<[string, string]> = [
    ["local:auto", "本机 Sip · 自动（已安装的默认模型）"],
    ...localModels.map(
      (m) => [`local:${m.id}`, `本机 Sip · ${m.name}${m.installed ? "" : "（未安装）"}`] as [string, string],
    ),
    ...cloudProfiles.map(
      (p) => [`cloud:${p.id}`, `云端 · ${cloudProfileLabel(p)}${p.hasApiKey ? "" : "（未填 Key）"}`] as [string, string],
    ),
  ];

  const isCloudDefault = curAsrDefault.startsWith("cloud:");
  const recCloud: Array<[string, string]> = [
    ["siliconflow", "Qwen3-ASR，中文与术语准确"],
    ["doubao", "极速版，逐句时间轴最准"],
  ];

  return `
    ${sectionHeader("视频字幕与语音", "设置视频双语字幕、语音识别与朗读服务。")}
    <div class="group">
      <div class="group-title">视频双语字幕</div>
      <div class="items">
        <div class="item">
          <div class="item-info"><span class="item-label">自动启用双语字幕</span><span class="item-desc">打开支持视频站时自动挂载 Sip 双语字幕浮层。</span></div>
          <input type="checkbox" class="toggle" data-toggle="youtubeDualSubEnabled" ${settings.youtubeDualSubEnabled ? "checked" : ""} />
        </div>
        <div class="item">
          <div class="item-info"><span class="item-label">模糊中文背诵</span><span class="item-desc">先听原声猜意思，鼠标移到字幕上再显形中文。</span></div>
          <input type="checkbox" class="toggle" data-toggle="youtubeBlurZh" ${settings.youtubeBlurZh ? "checked" : ""} />
        </div>
        <div class="item">
          <div class="item-info"><span class="item-label">智能合并碎片字幕</span><span class="item-desc">只合并相邻短片段。YouTube 长句按时间分屏。</span></div>
          <input type="checkbox" class="toggle" data-toggle="smartMergeCaptions" ${settings.smartMergeCaptions ? "checked" : ""} />
        </div>
        <div class="item">
          <div class="item-info"><span class="item-label">字幕字号缩放</span><span class="item-desc">整体缩放。YouTube 播放器内可分别调节原文和译文字号。</span></div>
          <div class="range-wrap">
            <input type="range" id="subScaleRange" min="0.8" max="1.5" step="0.05" value="${scale}" />
            <span class="range-val">${scale.toFixed(2)}×</span>
          </div>
        </div>
      </div>
    </div>

    <div class="group">
      <div class="group-title">ASR 语音识别 · 默认使用</div>
      <div class="items">
        <div class="item">
          <div class="item-info">
            <span class="item-label">默认识别方式</span>
            <span class="item-desc">${isCloudDefault ? "云端模型：音频会上传至所选服务，按量计费。" : "本机模型：免费，音频不离开这台电脑。"}</span>
          </div>
          <select class="select" id="asrDefaultSelect" style="min-width:220px;">
            ${asrOptions
              .map(([v, lbl]) => `<option value="${escapeHtml(v)}" ${curAsrDefault === v ? "selected" : ""}>${escapeHtml(lbl)}</option>`)
              .join("")}
          </select>
        </div>
      </div>
    </div>

    <div class="group">
      <div class="group-title">推荐</div>
      <div class="asr-rec-grid">
        <div class="asr-rec-card">
          <div class="asr-rec-head"><span>本机 Sip</span><span class="badge-soft ok">推荐</span></div>
          <div class="asr-rec-sub">免费，与桌面端共用模型，音频不上传</div>
          <div class="asr-rec-item">
            <span class="cfg-icon">${cbIcon("mic", 14)}</span>
            <div class="asr-rec-item-info">
              <b>本机语音识别</b>
              <span>${
                !status.connected
                  ? "连接本机 Sip 后可直接管理模型"
                  : activeLocalDl
                    ? `正在安装 ${Math.round(activeLocalDl.progress * 100)}%`
                    : installedLocal.length
                      ? `已安装 ${installedLocal.length} 个模型`
                      : localVoiceBusy
                        ? "正在读取模型…"
                        : localVoiceError || "按需下载，不占浏览器空间"
              }</span>
            </div>
            ${
              status.connected
                ? `<button type="button" class="btn ${installedLocal.length ? "" : "btn-pri"}" id="btnOpenLocalAsr">${installedLocal.length ? "管理" : "安装 / 管理"}</button>`
                : `<button type="button" class="btn" id="btnGoConnectAsr">去连接</button>`
            }
          </div>
        </div>
        <div class="asr-rec-card">
          <div class="asr-rec-head"><span>云端服务</span><span class="badge-soft accent">更快</span></div>
          <div class="asr-rec-sub">无 Sip 时填入 Key 即可转写公开直链音频</div>
          ${recCloud
            .map(([pid, why]) => {
              const saved = cloudProfiles.find((p) => p.provider === pid && p.hasApiKey);
              return `<div class="asr-rec-item">
                <span class="cfg-icon">${escapeHtml(shortAsrName(pid).slice(0, 1))}</span>
                <div class="asr-rec-item-info">
                  <b>${escapeHtml(shortAsrName(pid))}</b>
                  <span>${escapeHtml(why)}</span>
                </div>
                ${
                  saved
                    ? `<button type="button" class="ready-tag" data-edit-asr="${escapeHtml(saved.id)}"><span class="status-dot ok"></span>已配置</button>`
                    : `<button type="button" class="btn" data-new-asr="${escapeHtml(pid)}">配置</button>`
                }
              </div>`;
            })
            .join("")}
        </div>
      </div>
    </div>

    <div class="group">
      <div class="group-head">
        <span class="group-title">已添加</span>
        <button type="button" class="btn" id="btnOpenAsrPicker">＋ 添加其他</button>
      </div>
      <div class="items">
        ${
          installedLocal.length === 0 && cloudProfiles.length === 0
            ? `<div class="cfg-empty"><span>还没有添加任何识别服务。连接 Sip 使用本机模型，或从上方推荐中选择一个云端服务。</span></div>`
            : `${installedLocal
                .map((m) => {
                  const isDef = curAsrDefault === `local:${m.id}`;
                  return `<div class="cfg-row" id="asr-row-local-${escapeHtml(m.id)}" data-open-local-asr="1" role="button" tabindex="0">
                    <span class="cfg-icon">${cbIcon("mic", 14)}</span>
                    <div class="cfg-info">
                      <span class="cfg-name">${escapeHtml(m.name)} <span class="badge-soft">本机</span> ${isDef ? '<span class="badge-soft ok">默认</span>' : ""}</span>
                      <span class="cfg-sub">已安装 · 免费 · 音频不上传</span>
                    </div>
                    <div class="cfg-actions"><span class="status-dot ok"></span><span style="color:var(--muted);">›</span></div>
                  </div>`;
                })
                .join("")}
              ${cloudProfiles
                .map((p) => {
                  const isDef = curAsrDefault === `cloud:${p.id}`;
                  return `<div class="cfg-row" data-edit-asr="${escapeHtml(p.id)}" role="button" tabindex="0">
                    <span class="cfg-icon">${escapeHtml(cloudProfileLabel(p).slice(0, 1))}</span>
                    <div class="cfg-info">
                      <span class="cfg-name">${escapeHtml(cloudProfileLabel(p))} <span class="badge-soft">云端</span> ${isDef ? '<span class="badge-soft ok">默认</span>' : ""}</span>
                      <span class="cfg-sub">${escapeHtml(p.hasApiKey ? p.model : "尚未填写 API Key，点击继续配置")}</span>
                    </div>
                    <div class="cfg-actions"><span class="status-dot ${p.hasApiKey ? "ok" : "err"}"></span><span style="color:var(--muted);">›</span></div>
                  </div>`;
                })
                .join("")}`
        }
      </div>
    </div>

    <div class="group">
      <div class="group-title">识别与听写选项</div>
      <div class="items">
        <div class="item">
          <div class="item-info">
            <span class="item-label">伴读语音输入</span>
            <span class="item-desc">默认使用本机 Sip 听写，录音不离开电脑；浏览器语音可能联网。</span>
          </div>
          <div class="seg">
            <button type="button" class="seg-btn ${voiceMode === "local" ? "active" : ""}" data-voice-mode="local">本机 Sip</button>
            <button type="button" class="seg-btn ${voiceMode === "browser" ? "active" : ""}" data-voice-mode="browser">浏览器识别</button>
          </div>
        </div>
        <div class="item">
          <div class="item-info">
            <span class="item-label" style="display:inline-flex;align-items:center;gap:7px;">
              <span class="status-dot ${micPermState === "granted" ? "ok" : micPermState === "denied" ? "err" : ""}" ${micPermState === "prompt" || micPermState === "unknown" ? 'style="background:#d97706;"' : ""}></span ${safariExtension() ? "hidden" : ""}>
              浏览器麦克风权限
            </span>
            <span class="item-desc" ${micPermErr ? 'style="color:var(--err);"' : ""}>${escapeHtml(
              safariExtension()
                ? "在网页或独立窗口内点麦克风授权。网页被拦截时，到 Safari 的「设置 → 网站 → 麦克风」允许当前网站。"
                : micPermMsg ||
                (micPermState === "granted"
                  ? "已授权（侧栏点麦克风即可直接说话）"
                  : micPermState === "denied"
                    ? "已被 Chrome 拦截，请前往设置改为「允许」"
                    : "尚未授权，授权一次后侧栏点麦克风即可直接说话"),
            )}</span>
          </div>
          <div class="item-ctrl">
            ${
              safariExtension() ? "" : micPermState === "granted"
                ? `<span class="badge-soft ok">已开启</span>`
                : micPermState === "denied"
                  ? `<button type="button" class="btn btn-pri" id="btnOpenMicSettings">打开 Chrome 麦克风设置</button>`
                  : `<button type="button" class="btn btn-pri" id="btnGrantMic" ${micPermBusy ? "disabled" : ""}>${micPermBusy ? "授权中…" : "一键开启麦克风"}</button>`
            }
          </div>
        </div>
        <div class="item">
          <div class="item-info">
            <span class="item-label">参考页面标题与简介作为热词</span>
            <span class="item-desc">提高人名和专有名词识别率；使用云端模型时这些信息会一并发送。</span>
          </div>
          <input type="checkbox" class="toggle" data-toggle="cloudAsrUseContext" ${settings.cloudAsrUseContext !== false ? "checked" : ""} />
        </div>
      </div>
    </div>

    ${(() => {
      const ttsCatalog = localVoiceCatalog?.tts;
      const ttsModels = ttsCatalog?.models ?? [];
      const curTts = settings.voiceTts || ttsModels.find((m) => m.installed)?.id || ttsModels[0]?.id || "melo";
      const curTtsModel = ttsModels.find((m) => m.id === curTts);
      const ttsDl = curTtsModel
        ? localVoiceCatalog?.downloads.find((d) => d.id === `local-tts:${curTtsModel.id}`)
        : undefined;
      const curSpeaker = settings.voiceSpeaker || "zf_001";
      const curRate = String(settings.voiceRate ?? 1);
      const anyDl = localVoiceCatalog?.downloads.some((d) => !d.done) ?? false;
      const ttsLabel = (id: string) => (id === "melo" ? "MeloTTS" : "Kokoro");
      const ttsSizeMb = (bytes: number) => Math.max(1, Math.ceil((bytes || 0) / 1048576));
      return `
    <div class="group">
      <div class="group-title">朗读（TTS）</div>
      <div class="items">
        ${serviceRow()}
        ${cloudEnabled() ? "" : `
        <div class="item">
          <div class="item-info">
            <span class="item-label">朗读模型</span>
            <span class="item-desc">${
              !status.connected
                ? "连接本机 Sip 后可选择与下载本机朗读模型。"
                : ttsCatalog && !ttsCatalog.supported
                  ? "当前系统暂不支持本机朗读。"
                  : "用于「朗读这一页」和双语朗读，与桌面端共用模型。"
            }</span>
          </div>
          <div class="item-ctrl" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
            ${
              status.connected && ttsCatalog?.supported && ttsModels.length > 0
                ? `<select class="select" id="ttsModelSelect" aria-label="朗读" style="min-width:170px;">
                    ${ttsModels
                      .map(
                        (m) =>
                          `<option value="${escapeHtml(m.id)}" ${m.id === curTts ? "selected" : ""}>${escapeHtml(ttsLabel(m.id))}${m.installed ? " · 已安装" : ` · ${ttsSizeMb(m.bytes)} MB`}</option>`,
                      )
                      .join("")}
                  </select>`
                : `<span class="badge-soft">${status.connected ? "加载中或不支持" : "需连接 Sip"}</span>`
            }
          </div>
        </div>
        ${
          status.connected && ttsCatalog?.supported && curTtsModel && !curTtsModel.installed
            ? `<div class="item">
                <div class="item-info">
                  <span class="item-label">${escapeHtml(ttsLabel(curTtsModel.id))} 尚未安装</span>
                  <span class="item-desc">${
                    ttsDl && !ttsDl.done
                      ? `正在安装 ${Math.round(ttsDl.progress * 100)}%…`
                      : ttsDl?.error
                        ? "安装失败，请检查网络后重试。"
                        : `模型约 ${ttsSizeMb(curTtsModel.bytes)} MB，首次还需下载运行组件。`
                  }</span>
                </div>
                <div class="item-ctrl" style="display:flex;gap:6px;">
                  ${
                    confirmTtsInstallId === curTtsModel.id
                      ? `<button type="button" class="btn btn-pri" id="btnConfirmInstallTts" data-tts-id="${escapeHtml(curTtsModel.id)}">确认下载</button>
                         <button type="button" class="btn" id="btnCancelInstallTts">取消</button>`
                      : `<button type="button" class="btn btn-pri" id="btnAskInstallTts" data-tts-id="${escapeHtml(curTtsModel.id)}" ${anyDl ? "disabled" : ""}>${
                          ttsDl && !ttsDl.done ? `安装中 ${Math.round(ttsDl.progress * 100)}%` : `下载 · ${ttsSizeMb(curTtsModel.bytes)} MB`
                        }</button>`
                  }
                </div>
              </div>`
            : ""
        }
        ${
          status.connected && ttsCatalog?.supported && curTts === "kokoro"
            ? `<div class="item">
                <div class="item-info">
                  <span class="item-label">朗读音色</span>
                  <span class="item-desc">切换 Kokoro 内置中英文人声。</span>
                </div>
                <select class="select" id="ttsSpeakerSelect" aria-label="音色" style="min-width:140px;">
                  ${["zf_001", "zf_002", "zf_003", "zf_004", "zm_009", "zm_010", "zm_011", "zm_012"]
                    .map(
                      (id) =>
                        `<option value="${id}" ${curSpeaker === id ? "selected" : ""}>${id.startsWith("zf") ? "女声 " : "男声 "}${id.slice(-3)}</option>`,
                    )
                    .join("")}
                </select>
              </div>`
            : ""
        }
        `}
        <div class="item">
          <div class="item-info">
            <span class="item-label">默认语速</span>
            <span class="item-desc">调整朗读这一页和选文朗读的播放速度。</span>
          </div>
          <select class="select" id="ttsRateSelect" aria-label="语速" style="min-width:120px;">
            ${[0.75, 1, 1.25, 1.5, 1.75, 2]
              .map((r) => `<option value="${r}" ${String(r) === curRate ? "selected" : ""}>${r} ×</option>`)
              .join("")}
          </select>
        </div>
      </div>
    </div>
    <div class="group">
      <div class="group-title">本地文件</div>
      <div class="items">
        <div class="item">
          <div class="item-info">
            <span class="item-label">本地音视频转字幕</span>
            <span class="item-desc">打开独立页选择本机音频或视频文件，调用本机模型生成 SRT。</span>
          </div>
          <button type="button" class="btn" id="btnOpenLocalVoiceFiles">打开本地文件转写页</button>
        </div>
      </div>
    </div>`;
    })()}
  `;
}

function renderPrompts(): string {
  const scopeLabel: Record<QuickPromptScope, string> = {
    all: "全场景",
    article: "仅文章",
    media: "仅音视频",
    book: "仅电子书",
  };
  const cats = listQuickPromptCategories(quickPrompts);
  if (promptCat !== "all" && !cats.includes(promptCat)) promptCat = "all";
  const visible = filterQuickPrompts(quickPrompts, {
    category: promptCat,
    query: promptQuery,
  });
  const canReorder = !promptQuery.trim() && promptCat === "all";
  const syncText = quickPromptsSynced
    ? `已与本机 Sip 实时互通（共 ${quickPrompts.length} 条）`
    : `离线模式 · 暂存本机，连接 Sip 后自动同步（共 ${quickPrompts.length} 条）`;

  return `
    ${sectionHeader("快捷提示词", "与 Sip 桌面端双向打通；在伴读输入框输入 / 或点斜杠按钮一键调用。")}
    <div class="overview-bar">
      <div class="overview-main">
        <span class="overview-label">同步状态</span>
        <span class="overview-value">
          <span class="status-dot ${quickPromptsSynced ? "ok" : ""}" ${quickPromptsSynced ? "" : 'style="background:#d97706;"'}></span>
          <span style="font-size:13px;font-weight:600;">${escapeHtml(syncText)}</span>
        </span>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        ${
          status.connected
            ? `<button type="button" class="btn" id="btnSyncPrompts" ${quickPromptsBusy ? "disabled" : ""}>${quickPromptsBusy ? "同步中…" : `${cbIcon("refresh", 13)}刷新同步`}</button>`
            : `<button type="button" class="btn" id="btnGoConnectPrompts">去连接 Sip</button>`
        }
        <button type="button" class="btn btn-pri" id="btnNewPrompt">＋ 新建提示词</button>
      </div>
    </div>

    <div class="qp-toolbar">
      <div class="qp-cats">
        ${
          cats.length > 0
            ? `<button type="button" class="btn ${promptCat === "all" ? "qp-cat-active" : ""}" style="height:28px;padding:0 10px;font-size:12px;" data-prompt-cat="all">全部 (${quickPrompts.length})</button>
               ${cats
                 .map(
                   (c) =>
                     `<button type="button" class="btn ${promptCat === c ? "qp-cat-active" : ""}" style="height:28px;padding:0 10px;font-size:12px;" data-prompt-cat="${escapeHtml(c)}">${escapeHtml(c)}</button>`,
                 )
                 .join("")}`
            : ""
        }
      </div>
      <div class="qp-tools-right">
        <input class="input" id="promptSearch" style="height:30px;min-width:190px;font-size:12.5px;" placeholder="搜索名称、短词或内容…" value="${escapeHtml(promptQuery)}" />
        <button type="button" class="btn ${resetPromptsArmed ? "btn-danger armed" : ""}" style="height:30px;padding:0 10px;font-size:12px;" id="btnResetPrompts">
          ${resetPromptsArmed ? "再次点击确认恢复" : `${cbIcon("rotateCcw", 12)}恢复默认`}
        </button>
      </div>
    </div>

    <div class="items">
      ${
        visible.length === 0
          ? `<div class="cfg-empty">
              <span>${quickPrompts.length === 0 ? "还没有快捷提示词，点击右上角「新建提示词」开始添加。" : "没有匹配的快捷提示词，可换个关键词或直接新建。"}</span>
            </div>`
          : visible
              .map((item, idx) => {
                const confirming = confirmDeletePromptId === item.id;
                return `<div class="prompt-row" data-prompt-id="${escapeHtml(item.id)}">
                  <div class="prompt-row-main">
                    <div class="prompt-row-head">
                      <span class="prompt-row-title">${escapeHtml(item.title)}</span>
                      ${item.slash ? `<span class="kbd">/${escapeHtml(item.slash)}</span>` : ""}
                      ${item.category ? `<span class="badge-soft">${escapeHtml(item.category)}</span>` : ""}
                      ${item.scope !== "all" ? `<span class="badge-soft accent">${escapeHtml(scopeLabel[item.scope])}</span>` : ""}
                    </div>
                    <div class="prompt-row-body">${escapeHtml(item.body.replace(/\s+/g, " ").trim())}</div>
                  </div>
                  <div class="prompt-row-actions">
                    ${
                      canReorder
                        ? `<button type="button" class="qp-icon-btn" data-move-prompt="${escapeHtml(item.id)}" data-move-delta="-1" ${idx === 0 ? "disabled" : ""} data-tip="上移" aria-label="上移">${cbIcon("arrowUp", 13)}</button>
                           <button type="button" class="qp-icon-btn" data-move-prompt="${escapeHtml(item.id)}" data-move-delta="1" ${idx === visible.length - 1 ? "disabled" : ""} data-tip="下移" aria-label="下移">${cbIcon("arrowDown", 13)}</button>`
                        : ""
                    }
                    <button type="button" class="btn" style="height:28px;padding:0 10px;font-size:12px;" data-edit-prompt="${escapeHtml(item.id)}">${cbIcon("penLine", 12)}编辑</button>
                    ${
                      confirming
                        ? `<button type="button" class="btn btn-danger armed" style="height:28px;padding:0 9px;font-size:11.5px;" data-do-del-prompt="${escapeHtml(item.id)}">确认删除</button>
                           <button type="button" class="btn" style="height:28px;padding:0 8px;font-size:11.5px;" data-cancel-del-prompt>取消</button>`
                        : `<button type="button" class="qp-icon-btn del" data-ask-del-prompt="${escapeHtml(item.id)}" data-tip="删除" aria-label="删除">${cbIcon("trash", 13)}</button>`
                    }
                  </div>
                </div>`;
              })
              .join("")
      }
    </div>
  `;
}

function renderSupportQrCards(compact = false): string {
  const size = compact ? 96 : 108;
  return `
    <div class="about-qr-grid ${compact ? "compact" : ""}">
      <div class="about-qr-card ${modal?.kind === "support" && modal.focus === "wechat" ? "focused" : ""}">
        <div class="about-qr-frame ${compact ? "compact" : ""}">
          <img src="/about/about-wechat-qr.jpg" alt="向阳乔木推荐看公众号二维码" width="${size}" height="${size}" />
        </div>
        <div class="about-qr-copy">
          <div class="about-qr-title">
            <span class="qr-ico-ok">${cbIcon("messageCircle", 15)}</span>
            <span>关注公众号</span>
            <span class="badge-soft ok">更新与玩法</span>
          </div>
          <p>作者公众号「向阳乔木推荐看」，分享 AI 工具与模型评测。</p>
          <div class="about-qr-actions">
            <button type="button" class="btn btn-sm ${wechatCopied ? "copied" : ""}" data-copy-wechat>
              ${wechatCopied ? `${cbIcon("check", 12)}已复制` : `${cbIcon("copy", 12)}复制名称`}
            </button>
          </div>
        </div>
      </div>
      <div class="about-qr-card reward ${modal?.kind === "support" && modal.focus === "reward" ? "focused" : ""}">
        <div class="about-qr-frame ${compact ? "compact" : ""}">
          <img src="/about/about-reward-qr.png" alt="请向阳乔木喝杯咖啡赞赏码" width="${size}" height="${size}" />
        </div>
        <div class="about-qr-copy">
          <div class="about-qr-title">
            <span class="qr-ico-accent">${cbIcon("heart", 15)}</span>
            <span>请我喝杯咖啡</span>
            <span class="badge-soft accent">免费开源</span>
          </div>
          <p>无广告不收费，好用欢迎扫码支持。</p>
          <div class="about-qr-actions">
            <a class="btn btn-sm" href="https://github.com/joeseesun/sip" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">GitHub Star ${cbIcon("arrowUpRight", 12)}</a>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderAbout(): string {
  const rt = getBrowserRuntime()?.runtime as { getManifest?: () => { version?: string } } | undefined;
  const manifest = rt?.getManifest?.();
  const ver = manifest?.version || "0.4.0";
  const authorLinks = [
    { label: "qiaomu.ai", url: "https://qiaomu.ai" },
    { label: "乔木博客", url: "https://blog.qiaomu.ai" },
    { label: "Next Token", url: "https://nexttoken.tv" },
    { label: "X (@vista8)", url: "https://x.com/vista8" },
    { label: "GitHub", url: "https://github.com/joeseesun" },
  ];
  const brewCmd = "brew install --cask joeseesun/tap/sip";
  return `
    ${sectionHeader("关于 Sip", "网页双语阅读与 AI 伴读。")}
    <div class="about-hero">
      <img src="/icon/128.png" alt="Sip" />
      <div style="flex:1;min-width:180px;">
        <h2>Sip · 细品</h2>
        <p>浏览器扩展 v${escapeHtml(ver)}</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <a class="btn" href="https://sip.qiaomu.ai" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">官网 ${cbIcon("arrowUpRight", 12)}</a>
        <a class="btn" href="https://github.com/joeseesun/sip" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">GitHub ${cbIcon("arrowUpRight", 12)}</a>
        <a class="btn" href="https://github.com/joeseesun/sip/issues/new" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">反馈</a>
      </div>
    </div>

    <div class="about-dl-card">
      <div class="about-dl-head">
        <span class="cfg-icon">${cbIcon("laptop", 15)}</span>
        <div class="about-dl-meta">
          <div class="about-dl-title">
            <span>${status.connected ? "已连接 Sip 桌面端" : "Sip 桌面端"}</span>
            <span class="badge-soft ${status.connected ? "ok" : "accent"}">${status.connected ? escapeHtml(status.version ? `v${status.version}` : "已连接") : "未连接"}</span>
          </div>
          <p class="about-dl-desc">macOS / Windows / Linux · 数据存本机</p>
        </div>
      </div>
      <div class="about-cap-grid">
        <span class="about-cap-item"><span class="about-cap-check">${cbIcon("check", 12)}</span><span>RSS、播客、视频、电子书合一</span></span>
        <span class="about-cap-item"><span class="about-cap-check">${cbIcon("check", 12)}</span><span>本机离线听写与朗读</span></span>
        <span class="about-cap-item"><span class="about-cap-check">${cbIcon("check", 12)}</span><span>直连 Claude / Codex / AGY</span></span>
        <span class="about-cap-item"><span class="about-cap-check">${cbIcon("check", 12)}</span><span>划线、生词、提示词实时同步</span></span>
      </div>
      <div class="about-brew-bar">
        <div class="about-brew-label">
          <span class="badge-soft">Homebrew</span>
          <span class="about-brew-sub">macOS</span>
        </div>
        <code class="about-brew-cmd" role="button" tabindex="0" data-tip="点击复制命令" aria-label="复制 Homebrew 安装命令">${escapeHtml(brewCmd)}</code>
        <button type="button" class="btn btn-sm ${brewCopied ? "copied" : ""}" id="btnCopyBrew">
          ${brewCopied ? `${cbIcon("check", 12)}已复制` : `${cbIcon("copy", 12)}复制`}
        </button>
      </div>
      <div class="about-dl-actions">
        <a class="btn btn-pri" href="https://sip.qiaomu.ai/download/" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">下载客户端 ${cbIcon("arrowUpRight", 13)}</a>
        <a class="btn" href="https://github.com/joeseesun/sip/releases/latest" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">macOS</a>
        <a class="btn" href="https://sip.qiaomu.ai/download/#windows" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">Windows</a>
        <a class="btn" href="https://sip.qiaomu.ai/download/#linux" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">Linux</a>
        ${status.connected ? "" : `<button type="button" class="btn" id="btnAboutGoConnect">去连接</button>`}
      </div>
    </div>

    ${renderSupportQrCards(false)}

    <div class="group">
      <div class="group-title">隐私说明</div>
      <div class="items">
        <div class="item">
          <div class="item-info">
            <span class="item-label">数据与隐私</span>
            <span class="item-desc">连接本机 Sip 时，划线、生词、笔记与本机语音仅在本机处理；独立模式下，仅在你主动授权免费翻译或自行配置 AI / 语音服务后，才将对应请求直连所选服务商。密钥只存本浏览器，不上传第三方。</span>
          </div>
          <a class="btn btn-sm" href="https://sip.qiaomu.ai/extension-privacy.html" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">隐私政策 ${cbIcon("arrowUpRight", 12)}</a>
        </div>
      </div>
    </div>

    <footer class="about-footer">
      <div class="about-footer-links">
        ${authorLinks
          .map(
            (lnk) =>
              `<a href="${escapeHtml(lnk.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(lnk.label)}</a>`,
          )
          .join("")}
      </div>
      <span class="about-footer-copy">© 2026 向阳乔木</span>
    </footer>
  `;
}

function renderModal(): string {
  if (!modal) return "";

  if (modal.kind === "provider-picker") {
    const presets = standaloneState?.presets ?? [];
    const accounts = standaloneState?.accounts ?? {};
    const q = modal.query.trim().toLowerCase();
    const groups: Array<[StandalonePresetView["tier"], string]> = [
      ["oauth", "一键授权登录（仅 Chrome）"],
      ["api", "主流 API 服务"],
      ["local", "本机离线模型（高级备选）"],
    ];
    return `<div class="opt-modal-backdrop" data-modal-bg>
      <div class="opt-modal wide" role="dialog" aria-modal="true" aria-label="添加服务商">
        <div class="opt-modal-head">
          <span class="opt-modal-title">添加服务商</span>
          <button type="button" class="btn" style="height:28px;padding:0 9px;" data-modal-close aria-label="关闭">关闭</button>
        </div>
        <div class="opt-modal-body">
          <input class="input" id="pickerSearch" placeholder="搜索服务商（如 DeepSeek、Gemini、Ollama）" value="${escapeHtml(modal.query)}" />
          ${groups
            .map(([tier, label]) => {
              const items = presets.filter(
                (p) =>
                  p.tier === tier &&
                  (tier !== "oauth" || standaloneState?.oauthSupported) &&
                  (!q || `${p.name} ${p.note} ${p.id}`.toLowerCase().includes(q)),
              );
              if (!items.length) return "";
              return `<div class="picker-group-label">${escapeHtml(label)}</div>
                <div class="picker-grid">
                  ${items
                    .map((p) => {
                      const added = Boolean(accounts[p.id]?.usable);
                      return `<button type="button" class="picker-card" data-pick-provider="${escapeHtml(p.id)}">
                        <span class="cfg-icon">${escapeHtml(providerInitial(p.name))}</span>
                        <span class="picker-card-info">
                          <span class="picker-card-name">${escapeHtml(p.name)}</span>
                          <span class="picker-card-sub">${escapeHtml(p.note)}</span>
                        </span>
                        ${added ? '<span class="badge-soft ok">已加</span>' : ""}
                      </button>`;
                    })
                    .join("")}
                </div>`;
            })
            .join("")}
        </div>
      </div>
    </div>`;
  }

  if (modal.kind === "provider-edit") {
    const preset = presetOf(modal.id);
    if (!preset) return "";
    const acc = standaloneState?.accounts[modal.id];
    const isOAuthOnly = preset.oauthKind === "chatgpt" || preset.oauthKind === "codex";
    const isCustomOrLocal = preset.id === "custom" || preset.tier === "local";
    const modelChoices = Array.from(
      new Set([
        ...modal.fetchedModels,
        ...(acc?.fetchedModels ?? []),
        ...preset.models.map((m) => m.id),
      ].filter(Boolean)),
    );
    const mq = modal.modelQuery.trim().toLowerCase();
    const visibleModels = mq ? modelChoices.filter((m) => m.toLowerCase().includes(mq)) : modelChoices;

    return `<div class="opt-modal-backdrop" data-modal-bg>
      <div class="opt-modal" role="dialog" aria-modal="true" aria-label="配置 ${escapeHtml(preset.name)}">
        <div class="opt-modal-head">
          <span class="opt-modal-title">${escapeHtml(preset.name)}</span>
          <button type="button" class="btn" style="height:28px;padding:0 9px;" data-modal-close aria-label="关闭">关闭</button>
        </div>
        <div class="opt-modal-body">
          <div class="opt-hint">${escapeHtml(preset.note)}${preset.keyHelpUrl ? ` · <a href="${escapeHtml(preset.keyHelpUrl)}" target="_blank" rel="noopener noreferrer">获取 API Key</a>` : ""}</div>
          ${
            preset.oauthKind && standaloneState?.oauthSupported
              ? `<div class="opt-input-row">
                  <button type="button" class="btn btn-pri" id="modalOAuthStart" ${oauthBusyKind === preset.oauthKind ? "disabled" : ""}>
                    ${oauthBusyKind === preset.oauthKind ? "等待授权…" : acc?.hasOAuth ? "重新授权登录" : "一键授权登录"}
                  </button>
                  ${acc?.hasOAuth ? `<span class="opt-status ok">已登录：${escapeHtml(acc.oauthEmail || preset.name)}</span>` : ""}
                </div>`
              : ""
          }
          ${
            !isOAuthOnly
              ? `<div class="opt-field">
                  <label for="peApiKey">${preset.tier === "local" ? "API Key（本机通常留空）" : "API Key（仅保存在本机浏览器）"}</label>
                  <div class="opt-input-row">
                    <input class="input" id="peApiKey" type="${modal.showKey ? "text" : "password"}" value="${escapeHtml(modal.apiKeyDraft)}" placeholder="${acc?.hasApiKey ? `已保存（${acc.apiKeyMask}），留空保留` : "sk-…"}" />
                    <button type="button" class="btn" id="peToggleKey">${modal.showKey ? "隐藏" : "显示"}</button>
                  </div>
                </div>`
              : ""
          }
          ${
            !isOAuthOnly
              ? isCustomOrLocal
                ? `<div class="opt-field">
                    <label for="peBaseUrl">接口地址</label>
                    <input class="input" id="peBaseUrl" value="${escapeHtml(modal.baseUrlDraft)}" placeholder="https://api.example.com/v1/chat/completions" />
                  </div>`
                : `<details class="opt-details">
                    <summary>高级：自定义接口地址</summary>
                    <div class="opt-field" style="padding-top:6px;">
                      <input class="input" id="peBaseUrl" value="${escapeHtml(modal.baseUrlDraft)}" />
                    </div>
                  </details>`
              : ""
          }
          <div class="opt-field">
            <label for="peModel">默认模型</label>
            <div class="opt-input-row">
              <input class="input" id="peModel" value="${escapeHtml(modal.modelDraft)}" placeholder="${escapeHtml(preset.defaultModel || "输入或拉取模型 ID")}" />
              <button type="button" class="btn" id="peFetchModels" ${modal.fetchBusy ? "disabled" : ""}>
                ${modal.fetchBusy ? "拉取中…" : "拉取模型"}
              </button>
            </div>
            ${modal.fetchMsg ? `<div class="opt-status ${modal.fetchErr ? "err" : "ok"}">${escapeHtml(modal.fetchMsg)}</div>` : ""}
          </div>
          ${
            modelChoices.length > 0
              ? `<div class="opt-field">
                  ${modelChoices.length >= 6 ? `<input class="input" id="peModelQuery" placeholder="在 ${modelChoices.length} 个模型中筛选…" value="${escapeHtml(modal.modelQuery)}" />` : ""}
                  <div class="fetched-models">
                    ${visibleModels
                      .slice(0, 80)
                      .map(
                        (m) => `<button type="button" class="fetched-model-row ${modal!.kind === "provider-edit" && modal!.modelDraft === m ? "active" : ""}" data-pick-model="${escapeHtml(m)}">
                          <span>${escapeHtml(m)}</span>
                          ${modal!.kind === "provider-edit" && modal!.modelDraft === m ? "<span>当前</span>" : ""}
                        </button>`,
                      )
                      .join("")}
                  </div>
                </div>`
              : ""
          }
          ${modal.testMsg ? `<div class="opt-status ${modal.testErr ? "err" : "ok"}" role="status">${escapeHtml(modal.testMsg)}</div>` : ""}
          ${
            modal.confirmRemove
              ? `<div class="opt-confirm-bar">
                  <span>确定移除「${escapeHtml(preset.name)}」及其本地凭据？</span>
                  <div style="display:flex;gap:6px;">
                    <button type="button" class="btn" id="peCancelRemove">取消</button>
                    <button type="button" class="btn btn-danger armed" id="peDoRemove">确认移除</button>
                  </div>
                </div>`
              : ""
          }
        </div>
        <div class="opt-modal-foot">
          ${acc ? `<button type="button" class="btn btn-danger" id="peAskRemove">移除</button>` : ""}
          <span class="spacer"></span>
          <button type="button" class="btn" id="peTestConn" ${modal.testBusy ? "disabled" : ""}>${modal.testBusy ? "测试中…" : "测试连接"}</button>
          <button type="button" class="btn" id="peSaveOnly">保存</button>
          <button type="button" class="btn btn-pri" id="peSaveDefault">保存并设为默认</button>
        </div>
      </div>
    </div>`;
  }

  if (modal.kind === "asr-picker") {
    const presets = cloudAsrState?.presets ?? [];
    const localModels = localVoiceCatalog?.asr ?? [];
    return `<div class="opt-modal-backdrop" data-modal-bg>
      <div class="opt-modal wide" role="dialog" aria-modal="true" aria-label="添加识别方式">
        <div class="opt-modal-head">
          <span class="opt-modal-title">添加识别方式</span>
          <button type="button" class="btn" style="height:28px;padding:0 9px;" data-modal-close>关闭</button>
        </div>
        <div class="opt-modal-body">
          <div class="opt-hint">同一个云端服务可保存多个模型配置，填写名称即可区分。</div>
          ${
            localModels.length
              ? `<div class="picker-group-label">本机 Sip 引擎（免费，音频不上传）</div>
                <div class="picker-grid">
                  ${localModels
                    .map(
                      (m) => `<button type="button" class="picker-card" data-open-local-asr="1">
                        <span class="cfg-icon">${cbIcon("mic", 14)}</span>
                        <span class="picker-card-info">
                          <span class="picker-card-name">${escapeHtml(m.name)}</span>
                          <span class="picker-card-sub">${m.installed ? "已安装" : `约 ${m.size} MB`}</span>
                        </span>
                      </button>`,
                    )
                    .join("")}
                </div>`
              : ""
          }
          <div class="picker-group-label">云端服务（音频会上传并按量计费）</div>
          <div class="picker-grid">
            ${presets
              .map(
                (p) => `<button type="button" class="picker-card" data-new-asr="${escapeHtml(p.id)}">
                  <span class="cfg-icon">${escapeHtml(shortAsrName(p.id).slice(0, 1))}</span>
                  <span class="picker-card-info">
                    <span class="picker-card-name">${escapeHtml(shortAsrName(p.id))}</span>
                    <span class="picker-card-sub">${escapeHtml(p.note)}</span>
                  </span>
                </button>`,
              )
              .join("")}
          </div>
        </div>
      </div>
    </div>`;
  }

  if (modal.kind === "asr-cloud-edit") {
    const asrModal = modal;
    const presets = cloudAsrState?.presets ?? [];
    const preset = presets.find((p) => p.id === asrModal.provider) ?? presets[0];
    return `<div class="opt-modal-backdrop" data-modal-bg>
      <div class="opt-modal" role="dialog" aria-modal="true" aria-label="配置云端识别">
        <div class="opt-modal-head">
          <span class="opt-modal-title">${asrModal.isNew ? `添加 ${escapeHtml(shortAsrName(asrModal.provider))}` : `配置 ${escapeHtml(asrModal.name || shortAsrName(asrModal.provider))}`}</span>
          <button type="button" class="btn" style="height:28px;padding:0 9px;" data-modal-close>关闭</button>
        </div>
        <div class="opt-modal-body">
          ${preset ? `<div class="opt-hint">${escapeHtml(preset.note)}${preset.keyHelpUrl ? ` · <a href="${escapeHtml(preset.keyHelpUrl)}" target="_blank" rel="noopener noreferrer">获取 API Key</a>` : ""}</div>` : ""}
          <div class="opt-field">
            <label for="asrProviderSel">服务商</label>
            <select class="select" id="asrProviderSel">
              ${presets.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === asrModal.provider ? "selected" : ""}>${escapeHtml(p.label)}</option>`).join("")}
            </select>
          </div>
          <div class="opt-field">
            <label for="asrName">名称（可选）</label>
            <input class="input" id="asrName" value="${escapeHtml(modal.name)}" placeholder="${escapeHtml(shortAsrName(modal.provider))}" />
          </div>
          <div class="opt-field">
            <label for="asrModel">模型</label>
            <input class="input" id="asrModel" list="asrPresetModels" value="${escapeHtml(modal.model)}" placeholder="${escapeHtml(preset?.defaultModel || "")}" />
            <datalist id="asrPresetModels">${(preset?.models ?? []).map((m) => `<option value="${escapeHtml(m)}"></option>`).join("")}</datalist>
          </div>
          <div class="opt-field">
            <label for="asrApiKey">API Key（仅保存在本机浏览器）</label>
            <div class="opt-input-row">
              <input class="input" id="asrApiKey" type="${modal.showKey ? "text" : "password"}" value="${escapeHtml(modal.apiKeyDraft)}" placeholder="${modal.hasExistingKey ? `已保存（${modal.apiKeyMask}），留空保留` : "填写 API Key"}" />
              <button type="button" class="btn" id="asrToggleKey">${modal.showKey ? "隐藏" : "显示"}</button>
            </div>
          </div>
          <details class="opt-details" ${modal.provider === "custom" ? "open" : ""}>
            <summary>高级：自定义接口地址</summary>
            <div class="opt-field" style="padding-top:6px;">
              <input class="input" id="asrBaseUrl" value="${escapeHtml(modal.baseUrl)}" placeholder="https://api.example.com/v1" />
            </div>
          </details>
          ${modal.testMsg ? `<div class="opt-status ${modal.testErr ? "err" : "ok"}" role="status">${escapeHtml(modal.testMsg)}</div>` : ""}
          ${
            modal.confirmRemove
              ? `<div class="opt-confirm-bar">
                  <span>确定删除这项识别配置及其保存的 API Key？</span>
                  <div style="display:flex;gap:6px;">
                    <button type="button" class="btn" id="asrCancelRemove">取消</button>
                    <button type="button" class="btn btn-danger armed" id="asrDoRemove">确认删除</button>
                  </div>
                </div>`
              : ""
          }
        </div>
        <div class="opt-modal-foot">
          ${!modal.isNew ? `<button type="button" class="btn btn-danger" id="asrAskRemove">删除</button>` : ""}
          <span class="spacer"></span>
          <button type="button" class="btn" id="asrTestConn" ${modal.testBusy ? "disabled" : ""}>${modal.testBusy ? "测试中…" : "测试连接"}</button>
          <button type="button" class="btn" data-modal-close>取消</button>
          <button type="button" class="btn btn-pri" id="asrSaveBtn">保存</button>
        </div>
      </div>
    </div>`;
  }

  if (modal.kind === "asr-local") {
    const models = localVoiceCatalog?.asr ?? [];
    const downloads = localVoiceCatalog?.downloads ?? [];
    const curDef = settings.asrDefault || "local:auto";
    return `<div class="opt-modal-backdrop" data-modal-bg>
      <div class="opt-modal" role="dialog" aria-modal="true" aria-label="本机 Sip 语音识别模型">
        <div class="opt-modal-head">
          <span class="opt-modal-title">本机 Sip 语音识别</span>
          <button type="button" class="btn" style="height:28px;padding:0 9px;" data-modal-close>关闭</button>
        </div>
        <div class="opt-modal-body">
          <div class="opt-hint">模型与 Sip 桌面端共用，安装后完全离线运行，音频不离开这台电脑。</div>
          ${localVoiceError ? `<div class="opt-status err">${escapeHtml(localVoiceError)}</div>` : ""}
          ${
            models.length === 0
              ? `<div class="opt-status">${localVoiceBusy ? "正在读取本机模型…" : "暂无可用本机模型，请确认 Sip 桌面端版本支持 localVoice。"}</div>`
              : models
                  .map((m) => {
                    const dl = downloads.find((d) => d.id === `model:${m.id}` && !d.done);
                    const isDef = curDef === `local:${m.id}`;
                    const confirming = modal!.kind === "asr-local" && modal!.confirmInstallId === m.id;
                    return `<div class="asr-rec-item" style="flex-direction:column;align-items:stretch;gap:8px;">
                      <div style="display:flex;align-items:center;gap:10px;">
                        <span class="cfg-icon">${cbIcon("mic", 14)}</span>
                        <div class="asr-rec-item-info">
                          <b>${escapeHtml(m.name)}</b>
                          <span>${m.installed ? "已安装 · 免费离线" : dl ? `安装中 ${Math.round(dl.progress * 100)}%` : `约 ${m.size} MB`}</span>
                        </div>
                        ${
                          m.installed
                            ? isDef
                              ? `<span class="badge-soft ok">默认</span>`
                              : `<button type="button" class="btn" data-set-asr-default="local:${escapeHtml(m.id)}">设为默认</button>`
                            : dl
                              ? `<span class="badge-soft">下载中</span>`
                              : `<button type="button" class="btn btn-pri" data-ask-install-asr="${escapeHtml(m.id)}">下载并安装</button>`
                        }
                      </div>
                      ${dl ? `<div class="opt-progress"><i style="width:${Math.max(4, Math.round(dl.progress * 100))}%"></i></div>` : ""}
                      ${
                        confirming
                          ? `<div class="opt-confirm-bar">
                              <span>在本机 Sip 安装 ${escapeHtml(m.name)}（约 ${m.size} MB，首次另含运行组件）？</span>
                              <div style="display:flex;gap:6px;">
                                <button type="button" class="btn" data-cancel-install-asr>取消</button>
                                <button type="button" class="btn btn-pri" data-do-install-asr="${escapeHtml(m.id)}">确认安装</button>
                              </div>
                            </div>`
                          : ""
                      }
                    </div>`;
                  })
                  .join("")
          }
        </div>
        <div class="opt-modal-foot">
          <button type="button" class="btn" id="btnRefreshLocalAsr">刷新状态</button>
          <span class="spacer"></span>
          <button type="button" class="btn" data-modal-close>关闭</button>
        </div>
      </div>
    </div>`;
  }

  if (modal.kind === "prompt-edit") {
    const pm = modal;
    const cats = listQuickPromptCategories(quickPrompts);
    return `<div class="opt-modal-backdrop" data-modal-bg>
      <div class="opt-modal" role="dialog" aria-modal="true" aria-label="${pm.id ? "编辑快捷提示词" : "新建快捷提示词"}">
        <div class="opt-modal-head">
          <span class="opt-modal-title">${pm.id ? "编辑快捷提示词" : "新建快捷提示词"}</span>
          <button type="button" class="btn" style="height:28px;padding:0 9px;" data-modal-close aria-label="关闭">关闭</button>
        </div>
        <div class="opt-modal-body">
          <div class="opt-field">
            <label for="qpTitle">名称</label>
            <input class="input" id="qpTitle" value="${escapeHtml(pm.title)}" placeholder="如：费曼大白话讲透" />
          </div>
          <div class="opt-field">
            <label for="qpBody">提示词内容</label>
            <textarea class="textarea" id="qpBody" rows="4" placeholder="写下发给 AI 的完整指令…">${escapeHtml(pm.body)}</textarea>
          </div>
          <div class="qp-edit-grid">
            <div class="opt-field">
              <label for="qpSlash">斜杠短词（可选）</label>
              <input class="input" id="qpSlash" style="font-family:var(--font-mono);" value="${escapeHtml(pm.slash)}" placeholder="如 biz，输入 /biz 唤起" />
            </div>
            <div class="opt-field">
              <label for="qpCat">自定义分类（可选）</label>
              <input class="input" id="qpCat" value="${escapeHtml(pm.category)}" placeholder="不填则不分组" />
            </div>
          </div>
          ${
            cats.length > 0
              ? `<div class="chip-list" style="margin-top:-4px;">
                  ${cats
                    .map(
                      (c) =>
                        `<button type="button" class="domain-chip" style="cursor:pointer;" data-pick-qp-cat="${escapeHtml(c)}">${escapeHtml(c)}</button>`,
                    )
                    .join("")}
                </div>`
              : ""
          }
          <div class="opt-field">
            <label>适用场景</label>
            <div class="seg" style="align-self:flex-start;">
              ${QUICK_PROMPT_SCOPES.map(
                (sc) =>
                  `<button type="button" class="seg-btn ${pm.scope === sc.id ? "active" : ""}" data-pick-qp-scope="${sc.id}">${escapeHtml(sc.label)}</button>`,
              ).join("")}
            </div>
          </div>
          ${pm.err ? `<div class="opt-status err" role="alert">${escapeHtml(pm.err)}</div>` : ""}
        </div>
        <div class="opt-modal-foot">
          <button type="button" class="btn" data-modal-close>取消</button>
          <button type="button" class="btn btn-pri" id="qpSaveBtn" ${pm.saving ? "disabled" : ""}>${pm.saving ? "保存中…" : "保存"}</button>
        </div>
      </div>
    </div>`;
  }

  if (modal.kind === "support") {
    return `<div class="opt-modal-backdrop" data-modal-bg>
      <div class="opt-modal wide" role="dialog" aria-modal="true" aria-label="关注与支持">
        <div class="opt-modal-head">
          <span class="opt-modal-title">关注与支持</span>
          <button type="button" class="btn" style="height:28px;padding:0 9px;" data-modal-close aria-label="关闭">关闭</button>
        </div>
        <div class="opt-modal-body">
          ${renderSupportQrCards(true)}
        </div>
        <div class="opt-modal-foot">
          <span class="opt-hint" style="margin-right:auto;">安装桌面端？</span>
          <button type="button" class="btn" id="btnSupportGoAbout">查看下载方式</button>
        </div>
      </div>
    </div>`;
  }

  return "";
}

function render(): void {
  const scroll = app.querySelector<HTMLElement>(".content-scroll");
  const prevScrollTop = scroll?.scrollTop ?? 0;
  const focusId = (document.activeElement as HTMLElement | null)?.id;

  const body =
    section === "general"
      ? renderGeneral()
      : section === "sites"
        ? renderSites()
        : section === "companion"
          ? renderCompanion()
          : section === "prompts"
            ? renderPrompts()
            : section === "translation"
              ? renderTranslation()
              : section === "learning"
                ? renderLearning()
                : section === "media"
                  ? renderMedia()
                  : renderAbout();

  app.innerHTML = `
    <div class="shell ${menuOpen ? "menu-open" : ""}">
      <div class="backdrop" id="backdrop"></div>
      <aside class="sidebar">
        <div class="brand">
          <img src="/icon/32.png" alt="Sip" />
          <div class="brand-text">
            <span class="brand-name">Sip · 细品</span>
            <span class="brand-status"><span class="status-dot ${status.connected ? "ok" : "err"}"></span>${status.connected ? "已连接本机" : "未连接"}</span>
          </div>
        </div>
        ${NAV_GROUPS.map(
          (g) => `<div class="nav-group-label">${escapeHtml(g.label)}</div>${g.items
            .map(
              (it) => `<button type="button" class="nav-item ${section === it.id ? "active" : ""}" data-nav="${it.id}">${cbIcon(it.icon, 15)}<span>${escapeHtml(it.label)}</span></button>`,
            )
            .join("")}`,
        ).join("")}
        <div class="sidebar-support">
          <span class="sidebar-support-title">Sip 免费开源 · 无广告</span>
          <div class="sidebar-support-actions">
            <button type="button" class="sidebar-support-btn" data-open-support="wechat">
              <span class="qr-ico-ok">${cbIcon("messageCircle", 12)}</span>
              <span>公众号</span>
            </button>
            <button type="button" class="sidebar-support-btn" data-open-support="reward">
              <span class="qr-ico-accent">${cbIcon("heart", 12)}</span>
              <span>请喝咖啡</span>
            </button>
          </div>
        </div>
      </aside>
      <div class="main">
        <div class="mobile-bar">
          <button type="button" class="btn" id="btnMenu" style="height:30px;padding:0 10px;">菜单</button>
          <strong style="font-size:13.5px;">Sip · 扩展设置</strong>
          <span style="width:48px;"></span>
        </div>
        <div class="content-scroll">
          <div class="section">${body}</div>
        </div>
      </div>
      ${renderModal()}
    </div>
  `;

  const nextScroll = app.querySelector<HTMLElement>(".content-scroll");
  if (nextScroll) nextScroll.scrollTop = prevScrollTop;
  bind();
  if (focusId) {
    const el = document.getElementById(focusId);
    if (el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
      el.focus({ preventScroll: true });
      const len = el.value.length;
      try {
        el.setSelectionRange(len, len);
      } catch {
        // ignore input types without selection
      }
    }
  }
}

function openProviderEdit(id: string): void {
  const preset = presetOf(id);
  if (!preset) return;
  const acc = standaloneState?.accounts[id];
  modal = {
    kind: "provider-edit",
    id,
    apiKeyDraft: "",
    baseUrlDraft: acc?.baseUrl || preset.baseUrl,
    modelDraft: acc?.model || preset.defaultModel,
    showKey: false,
    fetchedModels: [],
    fetchBusy: false,
    fetchMsg: "",
    fetchErr: false,
    testBusy: false,
    testMsg: "",
    testErr: false,
    confirmRemove: false,
    modelQuery: "",
  };
  render();
}

function openCloudAsrEdit(profileIdOrNew: string, isNew: boolean): void {
  if (isNew) {
    const preset = cloudAsrState?.presets.find((p) => p.id === profileIdOrNew) ?? cloudAsrState?.presets[0];
    if (!preset) return;
    modal = {
      kind: "asr-cloud-edit",
      id: "",
      isNew: true,
      provider: preset.id,
      name: "",
      baseUrl: preset.baseUrl,
      model: preset.defaultModel,
      apiKeyDraft: "",
      hasExistingKey: false,
      apiKeyMask: "",
      protocol: preset.protocol,
      showKey: false,
      testBusy: false,
      testMsg: "",
      testErr: false,
      confirmRemove: false,
    };
  } else {
    const existing = cloudAsrState?.profiles.find((p) => p.id === profileIdOrNew);
    if (!existing) return;
    modal = {
      kind: "asr-cloud-edit",
      id: existing.id,
      isNew: false,
      provider: existing.provider,
      name: existing.name || "",
      baseUrl: existing.baseUrl,
      model: existing.model,
      apiKeyDraft: "",
      hasExistingKey: existing.hasApiKey,
      apiKeyMask: existing.apiKeyMask,
      protocol: existing.protocol,
      showKey: false,
      testBusy: false,
      testMsg: "",
      testErr: false,
      confirmRemove: false,
    };
  }
  render();
}

function bind(): void {
  app.querySelectorAll<HTMLButtonElement>("[data-nav]").forEach((btn) =>
    btn.addEventListener("click", () => {
      section = btn.dataset.nav as SectionId;
      location.hash = section;
      menuOpen = false;
      if (section !== "general") {
        recordingShortcut = null;
        shortcutError = "";
      }
      render();
      if (section === "media" && status.connected) void loadLocalVoiceCatalog();
      if (section === "prompts") void loadQuickPrompts(false);
    }),
  );
  app.querySelector("#btnMenu")?.addEventListener("click", () => {
    menuOpen = !menuOpen;
    render();
  });
  app.querySelector("#backdrop")?.addEventListener("click", () => {
    menuOpen = false;
    render();
  });

  // 连接与备份
  app.querySelector("#btnPair")?.addEventListener("click", async () => {
    if (pairBusy) return;
    pairBusy = true;
    render();
    try {
      const res = await sendBgMessage<{ ok?: boolean; connected?: boolean; status?: BridgeStatus; error?: string }>({ type: "SIP_AUTO_PAIR" });
      if (res?.status) status = res.status;
      if (res?.connected !== undefined) status = { ...status, ...res } as BridgeStatus;
      if (res?.ok) {
        showSaved("已连接本机 Sip");
        void loadCatalog(true);
        void loadLocalVoiceCatalog();
      } else {
        showSaved(res?.error || "连接失败，请确认 Sip 桌面端已启动", true);
      }
    } finally {
      pairBusy = false;
      render();
    }
  });
  app.querySelector("#btnTogglePairCode")?.addEventListener("click", () => {
    pairOpen = !pairOpen;
    render();
  });
  app.querySelector<HTMLFormElement>("#pairForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = (e.currentTarget as HTMLFormElement).querySelector<HTMLInputElement>("input[name='code']")?.value.trim() || "";
    if (!code) return;
    const res = await sendBgMessage<{ ok?: boolean; status?: BridgeStatus; error?: string }>({
      type: "SIP_APPLY_PAIR_CODE",
      code,
    });
    if (res?.status) status = res.status;
    if (res?.ok) {
      pairOpen = false;
      showSaved("已绑定连接码");
      void loadCatalog(true);
      void loadLocalVoiceCatalog();
    } else {
      showSaved(res?.error || "连接码无效", true);
    }
    render();
  });
  app.querySelector("#btnShortcuts")?.addEventListener("click", () => {
    const tabs = getBrowserRuntime()?.tabs as { create?: (opts: { url: string }) => Promise<unknown> | void } | undefined;
    void tabs?.create?.({ url: "chrome://extensions/shortcuts" });
  });
  app.querySelectorAll<HTMLButtonElement>("[data-rec-shortcut]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const id = btn.dataset.recShortcut as ShortcutActionId;
      if (recordingShortcut === id) {
        stopRecordingShortcut(true);
        render();
      } else {
        startRecordingShortcut(id);
      }
    }),
  );
  app.querySelector("[data-cancel-rec]")?.addEventListener("click", () => {
    stopRecordingShortcut(true);
    render();
  });
  app.querySelector("[data-toggle-manual-picker]")?.addEventListener("click", () => {
    manualPickerOpen = !manualPickerOpen;
    shortcutError = "";
    render();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-mod]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const key = btn.dataset.mod as keyof typeof manualMods;
      if (key in manualMods) {
        manualMods[key] = !manualMods[key];
        shortcutError = "";
        render();
      }
    }),
  );
  app.querySelector<HTMLSelectElement>("#manualKeySelect")?.addEventListener("change", (ev) => {
    manualCode = (ev.currentTarget as HTMLSelectElement).value;
    shortcutError = "";
  });
  app.querySelector("#btnApplyManualShortcut")?.addEventListener("click", () => {
    if (!recordingShortcut) return;
    const built = buildCanonicalShortcut(manualMods, manualCode);
    if (!built.ok) {
      shortcutError = built.error;
      render();
      return;
    }
    commitRecordedShortcut(recordingShortcut, built.shortcut);
  });
  app.querySelectorAll<HTMLButtonElement>("[data-clear-shortcut]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const id = btn.dataset.clearShortcut as ShortcutActionId;
      const next = { ...(settings.customShortcuts ?? {}), [id]: "" };
      stopRecordingShortcut(true);
      void savePatch({ customShortcuts: next }, "已清空该快捷键");
    }),
  );
  app.querySelectorAll<HTMLButtonElement>("[data-reset-one-shortcut]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const id = btn.dataset.resetOneShortcut as ShortcutActionId;
      const next = { ...(settings.customShortcuts ?? {}) };
      delete next[id];
      stopRecordingShortcut(true);
      void savePatch({ customShortcuts: next }, "已恢复默认快捷键");
    }),
  );
  app.querySelector("#btnResetShortcuts")?.addEventListener("click", () => {
    stopRecordingShortcut(true);
    void savePatch({ customShortcuts: {} }, "已恢复全部默认快捷键");
  });

  // 三连击单键编辑
  const tkInputs = Array.from(app.querySelectorAll<HTMLInputElement>("[data-tk-cmd]"));
  const readTkDraft = () => {
    const out = { bilingual: "", companion: "", clip: "", vocab: "" } as Record<TripleCommand, string>;
    for (const el of tkInputs) {
      const cmd = el.dataset.tkCmd as TripleCommand;
      out[cmd] = el.value.trim().toLowerCase();
    }
    return out;
  };
  for (const el of tkInputs) {
    el.addEventListener("focus", () => el.select());
    el.addEventListener("input", () => {
      el.value = el.value.toLowerCase();
      const check = validateTripleKeyMap(readTkDraft());
      if (!check.ok) {
        tripleKeyError = check.error;
        render();
        return;
      }
      tripleKeyError = "";
      void savePatch({ tripleKeyMap: check.map }, "三连击按键已保存");
    });
  }
  app.querySelector("#btnTripleKeyReset")?.addEventListener("click", () => {
    tripleKeyError = "";
    void savePatch({ tripleKeyMap: { ...DEFAULT_TRIPLE_KEY_MAP } }, "已恢复默认按键");
  });
  app.querySelector<HTMLTextAreaElement>("#tripleKeySites")?.addEventListener("change", (e) => {
    const raw = (e.target as HTMLTextAreaElement).value;
    const hosts = Array.from(
      new Set(
        raw
          .split(/[\n,;\s]+/)
          .map((s) => normalizeHost(s))
          .filter(Boolean),
      ),
    );
    void savePatch({ tripleKeyDisabledDomains: hosts });
  });

  app.querySelector("#btnExport")?.addEventListener("click", () => {
    const { token: _t, ...safe } = settings;
    const blob = new Blob([JSON.stringify(safe, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "sip-extension-settings.json";
    a.click();
    URL.revokeObjectURL(url);
    showSaved("已导出设置文件");
  });
  const importFile = app.querySelector<HTMLInputElement>("#importFile");
  app.querySelector("#btnImport")?.addEventListener("click", () => importFile?.click());
  importFile?.addEventListener("change", async () => {
    const f = importFile.files?.[0];
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text()) as Partial<ExtSettings>;
      const { token: _t, bridgeUrl: _b, ...safe } = parsed;
      await savePatch(safe, "已导入并应用设置");
    } catch {
      showSaved("备份文件格式无效", true);
    }
  });
  app.querySelector("#btnReset")?.addEventListener("click", async () => {
    if (!resetArmed) {
      resetArmed = true;
      render();
      clearTimeout(resetTimer);
      resetTimer = window.setTimeout(() => {
        resetArmed = false;
        render();
      }, 3000);
      return;
    }
    clearTimeout(resetTimer);
    resetArmed = false;
    const { token, bridgeUrl, ...defaults } = DEFAULT_EXT_SETTINGS;
    void token;
    void bridgeUrl;
    await savePatch(defaults, "已恢复默认设置");
  });

  // 网站规则
  app.querySelectorAll<HTMLFormElement>(".domain-form").forEach((form) =>
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const key = form.dataset.list as "autoBilingualDomains" | "disabledDomains" | "hiddenPillDomains";
      const raw = form.querySelector<HTMLInputElement>("input[name='host']")?.value.trim() || "";
      const host = normalizeHost(raw);
      if (!host) return;
      const next = Array.from(new Set([...(settings[key] ?? []), host]));
      await savePatch({ [key]: next });
    }),
  );
  app.querySelectorAll<HTMLButtonElement>("[data-rm-domain]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const key = btn.dataset.list as "autoBilingualDomains" | "disabledDomains" | "hiddenPillDomains";
      const host = btn.dataset.rmDomain || "";
      const next = (settings[key] ?? []).filter((d) => d !== host);
      await savePatch({ [key]: next });
    }),
  );

  // AI 伴读三分页
  app.querySelectorAll<HTMLButtonElement>("[data-companion-tab]").forEach((btn) =>
    btn.addEventListener("click", () => {
      companionTab = btn.dataset.companionTab as CompanionSubTab;
      render();
    }),
  );
  app.querySelector("#btnSyncCatalog")?.addEventListener("click", () => void loadCatalog(true));
  app.querySelector("#btnGoConnect")?.addEventListener("click", () => {
    section = "general";
    location.hash = "general";
    render();
  });
  app.querySelector("#btnGoConnectAsr")?.addEventListener("click", () => {
    section = "general";
    location.hash = "general";
    render();
  });
  app.querySelector("#btnAboutGoConnect")?.addEventListener("click", () => {
    section = "general";
    location.hash = "general";
    render();
  });
  const handleCopyBrew = async () => {
    const ok = await copyText("brew install --cask joeseesun/tap/sip");
    if (!ok) {
      showSaved("复制失败，请手动选中命令复制", true);
      return;
    }
    brewCopied = true;
    showSaved("已复制命令");
    render();
    clearTimeout(brewCopyTimer);
    brewCopyTimer = window.setTimeout(() => {
      brewCopied = false;
      if (section === "about") render();
    }, 2200);
  };
  app.querySelector("#btnCopyBrew")?.addEventListener("click", () => void handleCopyBrew());
  const brewCodeEl = app.querySelector<HTMLElement>(".about-brew-cmd");
  brewCodeEl?.addEventListener("click", () => void handleCopyBrew());
  brewCodeEl?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      void handleCopyBrew();
    }
  });
  app.querySelectorAll<HTMLButtonElement>("[data-copy-wechat]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const ok = await copyText("向阳乔木推荐看");
      if (!ok) {
        showSaved("复制失败，请手动搜索「向阳乔木推荐看」", true);
        return;
      }
      wechatCopied = true;
      showSaved("已复制「向阳乔木推荐看」");
      render();
      clearTimeout(wechatCopyTimer);
      wechatCopyTimer = window.setTimeout(() => {
        wechatCopied = false;
        if (section === "about" || modal?.kind === "support") render();
      }, 2200);
    }),
  );
  app.querySelectorAll<HTMLButtonElement>("[data-open-support]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const focus = btn.dataset.openSupport === "reward" ? "reward" : "wechat";
      modal = { kind: "support", focus };
      menuOpen = false;
      render();
    }),
  );
  app.querySelector("#btnSupportGoAbout")?.addEventListener("click", () => {
    modal = null;
    section = "about";
    location.hash = "about";
    render();
  });
  app.querySelector("#btnGoConnectPrompts")?.addEventListener("click", () => {
    section = "general";
    location.hash = "general";
    render();
  });
  app.querySelector("#btnSyncPrompts")?.addEventListener("click", () => void loadQuickPrompts(true));
  app.querySelector("#btnNewPrompt")?.addEventListener("click", () => {
    modal = {
      kind: "prompt-edit",
      id: null,
      title: "",
      slash: "",
      category: promptCat !== "all" ? promptCat : "",
      scope: "all",
      body: "",
      builtin: false,
      saving: false,
      err: "",
    };
    render();
    document.getElementById("qpTitle")?.focus({ preventScroll: true });
  });
  app.querySelector<HTMLInputElement>("#promptSearch")?.addEventListener("input", (e) => {
    promptQuery = (e.target as HTMLInputElement).value;
    render();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-prompt-cat]").forEach((btn) =>
    btn.addEventListener("click", () => {
      promptCat = btn.dataset.promptCat || "all";
      render();
    }),
  );
  app.querySelector("#btnResetPrompts")?.addEventListener("click", async () => {
    if (!resetPromptsArmed) {
      resetPromptsArmed = true;
      render();
      clearTimeout(resetPromptsTimer);
      resetPromptsTimer = window.setTimeout(() => {
        resetPromptsArmed = false;
        if (section === "prompts") render();
      }, 3000);
      return;
    }
    clearTimeout(resetPromptsTimer);
    resetPromptsArmed = false;
    confirmDeletePromptId = "";
    promptCat = "all";
    await persistQuickPrompts(
      DEFAULT_QUICK_PROMPTS.map((x) => ({ ...x })),
      "已恢复默认快捷提示词",
    );
    render();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-move-prompt]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const id = btn.dataset.movePrompt || "";
      const delta = Number(btn.dataset.moveDelta) === -1 ? -1 : 1;
      const nextList = moveQuickPromptInList(quickPrompts, id, delta);
      await persistQuickPrompts(nextList, "已调整顺序");
      render();
    }),
  );
  app.querySelectorAll<HTMLButtonElement>("[data-edit-prompt]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const item = quickPrompts.find((p) => p.id === btn.dataset.editPrompt);
      if (!item) return;
      modal = {
        kind: "prompt-edit",
        id: item.id,
        title: item.title,
        slash: item.slash ?? "",
        category: item.category ?? "",
        scope: item.scope,
        body: item.body,
        builtin: Boolean(item.builtin),
        saving: false,
        err: "",
      };
      render();
      document.getElementById("qpTitle")?.focus({ preventScroll: true });
    }),
  );
  app.querySelectorAll<HTMLButtonElement>("[data-ask-del-prompt]").forEach((btn) =>
    btn.addEventListener("click", () => {
      confirmDeletePromptId = btn.dataset.askDelPrompt || "";
      render();
    }),
  );
  app.querySelector("[data-cancel-del-prompt]")?.addEventListener("click", () => {
    confirmDeletePromptId = "";
    render();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-do-del-prompt]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const id = btn.dataset.doDelPrompt || "";
      confirmDeletePromptId = "";
      const nextList = deleteQuickPromptFromList(quickPrompts, id);
      await persistQuickPrompts(nextList, "已删除提示词");
      render();
    }),
  );
  app.querySelector("#btnOpenProviderPicker")?.addEventListener("click", () => {
    modal = { kind: "provider-picker", query: "" };
    render();
  });
  app.querySelectorAll<HTMLElement>("[data-open-provider]").forEach((el) => {
    const open = () => openProviderEdit(el.dataset.openProvider!);
    el.addEventListener("click", open);
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        open();
      }
    });
  });
  app.querySelectorAll<HTMLButtonElement>("[data-set-default-prov]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const providerId = btn.dataset.setDefaultProv || "";
      const model = btn.dataset.setDefaultModel || "";
      const nextScenarios = {
        ...(settings.aiScenarios ?? {}),
        default: { providerId, model },
      };
      void savePatch({ aiScenarios: nextScenarios, companionModelKey: `${providerId}::${model}` }, "已设为全局默认");
    }),
  );

  // 场景路由
  app.querySelectorAll<HTMLSelectElement>("[data-sc-prov]").forEach((sel) =>
    sel.addEventListener("change", () => {
      const id = sel.dataset.scProv as AiScenarioId;
      const providerId = sel.value;
      const nextScenarios = { ...(settings.aiScenarios ?? {}) };
      if (!providerId) {
        delete nextScenarios[id];
      } else {
        nextScenarios[id] = { providerId, model: "" };
      }
      const patch: Partial<ExtSettings> = { aiScenarios: nextScenarios };
      if (id === "default" && providerId) patch.companionModelKey = `${providerId}::`;
      void savePatch(patch);
    }),
  );
  app.querySelectorAll<HTMLSelectElement>("[data-sc-model]").forEach((sel) =>
    sel.addEventListener("change", () => {
      const id = sel.dataset.scModel as AiScenarioId;
      const model = sel.value;
      const prev = settings.aiScenarios?.[id] ?? {};
      const nextScenarios = {
        ...(settings.aiScenarios ?? {}),
        [id]: { ...prev, model },
      };
      void savePatch({ aiScenarios: nextScenarios });
    }),
  );
  app.querySelectorAll<HTMLSelectElement>("[data-sc-effort]").forEach((sel) =>
    sel.addEventListener("change", () => {
      const id = sel.dataset.scEffort as AiScenarioId;
      const effort = sel.value;
      const prev = settings.aiScenarios?.[id] ?? {};
      const nextScenarios = {
        ...(settings.aiScenarios ?? {}),
        [id]: { ...prev, effort },
      };
      void savePatch({ aiScenarios: nextScenarios });
    }),
  );

  // OAuth 手动回调
  app.querySelector<HTMLFormElement>("#oauthManualForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const callbackUrl = (e.currentTarget as HTMLFormElement).querySelector<HTMLInputElement>("input[name='callbackUrl']")?.value.trim() || "";
    if (!callbackUrl) return;
    const res = await sendBgMessage<{ ok?: boolean; error?: string }>({ type: "SIP_OAUTH_FINISH_MANUAL", callbackUrl });
    if (!res?.ok) showSaved(res?.error || "回调地址不匹配", true);
    else showSaved("已提交回调地址，正在完成登录…");
  });

  // 角色与排版 / 同步
  app.querySelectorAll<HTMLButtonElement>("[data-persona]").forEach((btn) =>
    btn.addEventListener("click", () => void savePatch({ companionPersonaId: btn.dataset.persona || "shiba-editor" })),
  );
  reading.bind();
  app.querySelector<HTMLTextAreaElement>("#globalPromptTa")?.addEventListener("change", (e) => {
    void savePatch({ companionGlobalPrompt: (e.target as HTMLTextAreaElement).value });
  });
  app.querySelector("#btnOfflineSync")?.addEventListener("click", async () => {
    if (syncBusy) return;
    syncBusy = true;
    render();
    try {
      const res = await sendBgMessage<{ ok?: boolean; pushed?: number; error?: string }>({ type: "SIP_OFFLINE_SYNC_NOW" });
      await loadStandaloneState();
      if (res?.ok) showSaved(`已同步 ${res.pushed ?? 0} 条离线记录`);
      else showSaved(res?.error || "同步失败", true);
    } finally {
      syncBusy = false;
      render();
    }
  });

  // ASR 页面入口
  app.querySelector<HTMLSelectElement>("#asrDefaultSelect")?.addEventListener("change", (e) => {
    const val = (e.target as HTMLSelectElement).value;
    const patch: Partial<ExtSettings> = { asrDefault: val };
    if (val.startsWith("local:") && val !== "local:auto") {
      patch.voiceAsr = val.slice("local:".length);
    }
    void savePatch(patch);
  });
  bindCloudTts(app, settings.voiceRate ?? 1, render, showSaved);
  app.querySelector<HTMLSelectElement>("#ttsModelSelect")?.addEventListener("change", (e) => {
    confirmTtsInstallId = "";
    void savePatch({ voiceTts: (e.target as HTMLSelectElement).value });
  });
  app.querySelector<HTMLSelectElement>("#ttsSpeakerSelect")?.addEventListener("change", (e) => {
    void savePatch({ voiceSpeaker: (e.target as HTMLSelectElement).value });
  });
  app.querySelector<HTMLSelectElement>("#ttsRateSelect")?.addEventListener("change", (e) => {
    void savePatch({ voiceRate: Number((e.target as HTMLSelectElement).value) });
  });
  app.querySelector("#btnAskInstallTts")?.addEventListener("click", (e) => {
    confirmTtsInstallId = (e.currentTarget as HTMLButtonElement).dataset.ttsId || "";
    render();
  });
  app.querySelector("#btnCancelInstallTts")?.addEventListener("click", () => {
    confirmTtsInstallId = "";
    render();
  });
  app.querySelector("#btnConfirmInstallTts")?.addEventListener("click", async (e) => {
    const modelId = (e.currentTarget as HTMLButtonElement).dataset.ttsId || "";
    confirmTtsInstallId = "";
    localVoiceError = "";
    render();
    try {
      await sendBgMessage({ type: "SIP_LOCAL_VOICE", action: "install", data: { model: modelId } });
      await loadLocalVoiceCatalog(true);
    } catch (err) {
      localVoiceError = err instanceof Error ? err.message : "启动安装失败";
      render();
    }
  });
  app.querySelector("#btnOpenLocalVoiceFiles")?.addEventListener("click", () => {
    const rt = getBrowserRuntime()?.runtime as { getURL?: (p: string) => string } | undefined;
    const tabs = getBrowserRuntime()?.tabs as { create?: (opts: { url: string }) => Promise<unknown> | void } | undefined;
    if (typeof rt?.getURL === "function") {
      void tabs?.create?.({ url: rt.getURL("popup.html?files") });
    }
  });
  app.querySelector("#btnOpenLocalAsr")?.addEventListener("click", () => {
    modal = { kind: "asr-local", confirmInstallId: "" };
    render();
    void loadLocalVoiceCatalog();
  });
  app.querySelectorAll<HTMLElement>("[data-open-local-asr]").forEach((el) => {
    const open = () => {
      modal = { kind: "asr-local", confirmInstallId: "" };
      render();
      void loadLocalVoiceCatalog();
    };
    el.addEventListener("click", open);
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        open();
      }
    });
  });
  app.querySelector("#btnOpenAsrPicker")?.addEventListener("click", () => {
    modal = { kind: "asr-picker" };
    render();
  });
  app.querySelectorAll<HTMLElement>("[data-new-asr]").forEach((btn) =>
    btn.addEventListener("click", () => openCloudAsrEdit(btn.dataset.newAsr!, true)),
  );
  app.querySelectorAll<HTMLElement>("[data-edit-asr]").forEach((el) => {
    const open = () => openCloudAsrEdit(el.dataset.editAsr!, false);
    el.addEventListener("click", open);
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        open();
      }
    });
  });

  // 翻译与学习
  app.querySelectorAll<HTMLButtonElement>("[data-selmode]").forEach((btn) =>
    btn.addEventListener("click", () => void savePatch({ selectionActionMode: btn.dataset.selmode as SelectionActionMode })),
  );
  app.querySelectorAll<HTMLButtonElement>("[data-toolbar-item]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const id = btn.dataset.toolbarItem as SelectionToolbarAction;
      const cur = normalizeSelectionToolbarItems(settings.selectionToolbarItems);
      const exists = cur.includes(id);
      if (exists && cur.length <= 1) {
        showSaved("至少保留 1 个操作条按钮", true);
        return;
      }
      const next = exists ? cur.filter((x) => x !== id) : [...cur, id];
      void savePatch({ selectionToolbarItems: next });
    }),
  );
  app.querySelectorAll<HTMLButtonElement>("[data-vocab-style]").forEach((btn) =>
    btn.addEventListener("click", () =>
      void savePatch({ vocabHighlightStyle: btn.dataset.vocabStyle as VocabHighlightStyle, vocabHighlightEnabled: true }),
    ),
  );
  app.querySelectorAll<HTMLButtonElement>("[data-dismode]").forEach((btn) =>
    btn.addEventListener("click", () => void savePatch({ bilingualDisplayMode: btn.dataset.dismode as BilingualDisplayMode })),
  );
  app.querySelectorAll<HTMLButtonElement>("[data-style]").forEach((btn) =>
    btn.addEventListener("click", () => void savePatch({ bilingualStyle: btn.dataset.style as BilingualStyle })),
  );
  app.querySelectorAll<HTMLButtonElement>("[data-engine]").forEach((btn) =>
    btn.addEventListener("click", () => void savePatch({ translateEngine: btn.dataset.engine as TranslateEngine })),
  );
  app.querySelector<HTMLSelectElement>("#selEngineSelect")?.addEventListener("change", (e) => {
    const val = (e.target as HTMLSelectElement).value;
    void savePatch({ selectionTranslateEngine: val ? (val as TranslateEngine) : null });
  });
  app.querySelectorAll<HTMLButtonElement>("[data-tpersona]").forEach((btn) =>
    btn.addEventListener("click", () => void savePatch({ translatePersona: btn.dataset.tpersona as TranslatePersona })),
  );
  app.querySelector<HTMLInputElement>("#togHoverMod")?.addEventListener("change", (e) => {
    void savePatch({ hoverModifier: (e.target as HTMLInputElement).checked ? "alt" : "off" });
  });
  app.querySelector<HTMLFormElement>("#glossaryForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    const src = form.querySelector<HTMLInputElement>("input[name='src']")?.value.trim() || "";
    const dst = form.querySelector<HTMLInputElement>("input[name='dst']")?.value.trim() || "";
    if (!src || !dst) return;
    const next = [...(settings.glossary ?? []).filter((g) => g.source.toLowerCase() !== src.toLowerCase()), { source: src, target: dst }];
    await savePatch({ glossary: next });
  });
  app.querySelectorAll<HTMLButtonElement>("[data-rm-glossary]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.rmGlossary);
      await savePatch({ glossary: (settings.glossary ?? []).filter((_, i) => i !== idx) });
    }),
  );
  app.querySelectorAll<HTMLButtonElement>("[data-level]").forEach((btn) =>
    btn.addEventListener("click", () => void savePatch({ englishLevel: btn.dataset.level as EnglishLevel })),
  );
  app.querySelectorAll<HTMLButtonElement>("[data-dmode]").forEach((btn) =>
    btn.addEventListener("click", () => void savePatch({ difficultMode: btn.dataset.dmode as DifficultMode })),
  );
  app.querySelector<HTMLInputElement>("#subScaleRange")?.addEventListener("change", (e) => {
    void savePatch({ youtubeFontScale: Number((e.target as HTMLInputElement).value) });
  });
  app.querySelectorAll<HTMLButtonElement>("[data-voice-mode]").forEach((btn) =>
    btn.addEventListener("click", () => void savePatch({ voiceInput: btn.dataset.voiceMode as "local" | "browser" })),
  );
  app.querySelector<HTMLButtonElement>("#btnOpenMicSettings")?.addEventListener("click", () => {
    void sendBgMessage({ type: "SIP_OPEN_MIC_SETTINGS" }).catch(() => {});
  });
  app.querySelector<HTMLButtonElement>("#btnGrantMic")?.addEventListener("click", async () => {
    if (micPermBusy) return;
    micPermBusy = true;
    micPermMsg = "";
    micPermErr = false;
    render();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      micPermState = "granted";
      micPermMsg = "已授权（侧栏点麦克风即可直接说话）";
      micPermErr = false;
      showSaved("麦克风已开启");
    } catch (e) {
      const { state } = await queryMicPermission();
      micPermState = state;
      const diagnosis = classifyMicError(e, {
        permissionState: state,
        safari: safariExtension(),
        isSidePanel: false,
        isDrawer: false,
      });
      micPermMsg = diagnosis.message;
      micPermErr = true;
    } finally {
      micPermBusy = false;
      render();
    }
  });

  // 通用布尔开关
  app.querySelectorAll<HTMLInputElement>("[data-toggle]").forEach((input) =>
    input.addEventListener("change", () => {
      const key = input.dataset.toggle as keyof ExtSettings;
      void savePatch({ [key]: input.checked } as Partial<ExtSettings>);
    }),
  );

  // 弹窗通用关闭（带拖出防误关）
  const bg = app.querySelector<HTMLElement>("[data-modal-bg]");
  if (bg) {
    bg.addEventListener("mousedown", (ev) => {
      backdropDownInsideModal = ev.target !== bg;
    });
    bg.addEventListener("click", (ev) => {
      if (ev.target === bg && !backdropDownInsideModal) {
        modal = null;
        render();
      }
      backdropDownInsideModal = false;
    });
  }
  app.querySelectorAll("[data-modal-close]").forEach((el) =>
    el.addEventListener("click", () => {
      modal = null;
      render();
    }),
  );

  // Provider Picker 弹窗
  app.querySelector<HTMLInputElement>("#pickerSearch")?.addEventListener("input", (e) => {
    if (modal?.kind !== "provider-picker") return;
    modal.query = (e.target as HTMLInputElement).value;
    render();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-pick-provider]").forEach((btn) =>
    btn.addEventListener("click", () => openProviderEdit(btn.dataset.pickProvider!)),
  );

  // Provider Edit 弹窗
  if (modal?.kind === "provider-edit") {
    const m = modal;
    app.querySelector<HTMLInputElement>("#peApiKey")?.addEventListener("input", (e) => {
      m.apiKeyDraft = (e.target as HTMLInputElement).value;
    });
    app.querySelector<HTMLInputElement>("#peBaseUrl")?.addEventListener("input", (e) => {
      m.baseUrlDraft = (e.target as HTMLInputElement).value;
    });
    app.querySelector<HTMLInputElement>("#peModel")?.addEventListener("input", (e) => {
      m.modelDraft = (e.target as HTMLInputElement).value;
    });
    app.querySelector<HTMLInputElement>("#peModelQuery")?.addEventListener("input", (e) => {
      m.modelQuery = (e.target as HTMLInputElement).value;
      render();
    });
    app.querySelector("#peToggleKey")?.addEventListener("click", () => {
      m.showKey = !m.showKey;
      render();
    });
    app.querySelectorAll<HTMLButtonElement>("[data-pick-model]").forEach((btn) =>
      btn.addEventListener("click", () => {
        m.modelDraft = btn.dataset.pickModel || "";
        render();
      }),
    );
    app.querySelector("#modalOAuthStart")?.addEventListener("click", async () => {
      const preset = presetOf(m.id);
      if (!preset?.oauthKind) return;
      oauthBusyKind = preset.oauthKind;
      oauthManualHint = "已打开授权页面；完成登录后会自动跳回。若未自动完成，可复制回调地址粘贴到页面顶部。";
      render();
      try {
        const res = await sendBgMessage<{ ok?: boolean; error?: string }>({ type: "SIP_OAUTH_START", kind: preset.oauthKind });
        await loadStandaloneState();
        if (res?.ok) {
          oauthManualHint = "";
          m.testMsg = "授权登录成功";
          m.testErr = false;
          void loadCatalog(true);
        } else {
          m.testMsg = res?.error || "授权未完成";
          m.testErr = true;
        }
      } finally {
        oauthBusyKind = "";
        render();
      }
    });
    app.querySelector("#peFetchModels")?.addEventListener("click", async () => {
      m.fetchBusy = true;
      m.fetchMsg = "";
      render();
      const res = await sendBgMessage<{ ok?: boolean; models?: string[]; ms?: number; error?: string; fallback?: boolean }>({
        type: "SIP_FETCH_STANDALONE_MODELS",
        providerId: m.id,
        apiKey: m.apiKeyDraft.trim() || undefined,
        baseUrl: m.baseUrlDraft.trim() || undefined,
      }).catch((err): { ok?: boolean; models?: string[]; ms?: number; error?: string; fallback?: boolean } => ({
        ok: false,
        error: err instanceof Error ? err.message : "拉取失败",
      }));
      m.fetchBusy = false;
      if (res?.ok && Array.isArray(res.models) && res.models.length > 0) {
        m.fetchedModels = res.models;
        if (!m.modelDraft.trim()) m.modelDraft = res.models[0]!;
        m.fetchMsg = res.fallback
          ? `已加载 ${res.models.length} 个预设模型`
          : `✓ 已拉取 ${res.models.length} 个模型 · ${res.ms ?? 0}ms`;
        m.fetchErr = false;
      } else {
        m.fetchMsg = res?.error || "未拉取到模型列表";
        m.fetchErr = true;
      }
      render();
    });
    app.querySelector("#peTestConn")?.addEventListener("click", async () => {
      m.testBusy = true;
      m.testMsg = "";
      render();
      const res = await sendBgMessage<{ ok?: boolean; ms?: number; error?: string }>({
        type: "SIP_TEST_STANDALONE_PROVIDER",
        providerId: m.id,
        apiKey: m.apiKeyDraft.trim() || undefined,
        baseUrl: m.baseUrlDraft.trim() || undefined,
        model: m.modelDraft.trim() || undefined,
      }).catch((err): { ok?: boolean; ms?: number; error?: string } => ({
        ok: false,
        error: err instanceof Error ? err.message : "测试失败",
      }));
      m.testBusy = false;
      m.testMsg = res?.ok ? `✓ 连接成功 · ${res.ms ?? 0}ms` : `× ${res?.error || "连接失败"}`;
      m.testErr = !res?.ok;
      render();
    });
    const saveProvider = async (makeDefault: boolean) => {
      const patch: Record<string, unknown> = {
        baseUrl: m.baseUrlDraft.trim(),
        model: m.modelDraft.trim(),
      };
      if (m.apiKeyDraft.trim()) patch.apiKey = m.apiKeyDraft.trim();
      if (m.fetchedModels.length > 0) patch.fetchedModels = m.fetchedModels;
      await sendBgMessage({
        type: "SIP_STANDALONE_CONFIG_SAVE",
        providerId: m.id,
        patch,
        makeActive: makeDefault,
      });
      await loadStandaloneState();
      if (makeDefault) {
        const nextScenarios = {
          ...(settings.aiScenarios ?? {}),
          default: { providerId: m.id, model: m.modelDraft.trim() },
        };
        await savePatch({ aiScenarios: nextScenarios, companionModelKey: `${m.id}::${m.modelDraft.trim()}` }, "已保存并设为默认");
      } else {
        showSaved("服务商已保存");
      }
      void loadCatalog(true);
      modal = null;
      render();
    };
    app.querySelector("#peSaveOnly")?.addEventListener("click", () => void saveProvider(false));
    app.querySelector("#peSaveDefault")?.addEventListener("click", () => void saveProvider(true));
    app.querySelector("#peAskRemove")?.addEventListener("click", () => {
      m.confirmRemove = true;
      render();
    });
    app.querySelector("#peCancelRemove")?.addEventListener("click", () => {
      m.confirmRemove = false;
      render();
    });
    app.querySelector("#peDoRemove")?.addEventListener("click", async () => {
      await sendBgMessage({ type: "SIP_OAUTH_LOGOUT", providerId: m.id });
      await loadStandaloneState();
      void loadCatalog(true);
      modal = null;
      showSaved("已移除该服务商");
      render();
    });
  }

  // Cloud ASR Edit 弹窗
  if (modal?.kind === "asr-cloud-edit") {
    const m = modal;
    app.querySelector<HTMLSelectElement>("#asrProviderSel")?.addEventListener("change", (e) => {
      const nextId = (e.target as HTMLSelectElement).value;
      const preset = cloudAsrState?.presets.find((p) => p.id === nextId);
      if (preset) {
        m.provider = preset.id;
        m.baseUrl = preset.baseUrl;
        m.model = preset.defaultModel;
        m.protocol = preset.protocol;
      }
      render();
    });
    app.querySelector<HTMLInputElement>("#asrName")?.addEventListener("input", (e) => {
      m.name = (e.target as HTMLInputElement).value;
    });
    app.querySelector<HTMLInputElement>("#asrModel")?.addEventListener("input", (e) => {
      m.model = (e.target as HTMLInputElement).value;
    });
    app.querySelector<HTMLInputElement>("#asrApiKey")?.addEventListener("input", (e) => {
      m.apiKeyDraft = (e.target as HTMLInputElement).value;
    });
    app.querySelector<HTMLInputElement>("#asrBaseUrl")?.addEventListener("input", (e) => {
      m.baseUrl = (e.target as HTMLInputElement).value;
    });
    app.querySelector("#asrToggleKey")?.addEventListener("click", () => {
      m.showKey = !m.showKey;
      render();
    });
    app.querySelector("#asrTestConn")?.addEventListener("click", async () => {
      m.testBusy = true;
      m.testMsg = "";
      render();
      const res = await sendBgMessage<{ ok?: boolean; ms?: number; error?: string }>({
        type: "SIP_CLOUD_ASR_TEST",
        patch: {
          id: m.id || undefined,
          provider: m.provider,
          baseUrl: m.baseUrl.trim(),
          model: m.model.trim(),
          protocol: m.protocol,
          ...(m.apiKeyDraft.trim() ? { apiKey: m.apiKeyDraft.trim() } : {}),
        },
      }).catch((err): { ok?: boolean; ms?: number; error?: string } => ({
        ok: false,
        error: err instanceof Error ? err.message : "测试失败",
      }));
      m.testBusy = false;
      m.testMsg = res?.ok ? `✓ 连接正常 · ${res.ms ?? 0}ms` : `× ${res?.error || "测试失败"}`;
      m.testErr = !res?.ok;
      render();
    });
    app.querySelector("#asrSaveBtn")?.addEventListener("click", async () => {
      const res = await sendBgMessage<{ ok?: boolean; id?: string }>({
        type: "SIP_CLOUD_ASR_CONFIG_SAVE",
        patch: {
          id: m.id || undefined,
          provider: m.provider,
          name: m.name.trim() || undefined,
          baseUrl: m.baseUrl.trim(),
          model: m.model.trim(),
          protocol: m.protocol,
          apiKey: m.apiKeyDraft.trim(),
        },
        keepExistingKey: !m.apiKeyDraft.trim(),
        makeActive: m.isNew,
      });
      await loadStandaloneState();
      if (m.isNew && res?.id && (!settings.asrDefault || settings.asrDefault === "local:auto")) {
        await savePatch({ asrDefault: `cloud:${res.id}` }, "已保存云端识别配置");
      } else {
        showSaved("已保存云端识别配置");
      }
      modal = null;
      render();
    });
    app.querySelector("#asrAskRemove")?.addEventListener("click", () => {
      m.confirmRemove = true;
      render();
    });
    app.querySelector("#asrCancelRemove")?.addEventListener("click", () => {
      m.confirmRemove = false;
      render();
    });
    app.querySelector("#asrDoRemove")?.addEventListener("click", async () => {
      await sendBgMessage({ type: "SIP_CLOUD_ASR_DELETE", id: m.id });
      await loadStandaloneState();
      if (settings.asrDefault === `cloud:${m.id}`) {
        await savePatch({ asrDefault: "local:auto" }, "已删除识别配置");
      } else {
        showSaved("已删除识别配置");
      }
      modal = null;
      render();
    });
  }

  // Local ASR 弹窗
  if (modal?.kind === "asr-local") {
    const m = modal;
    app.querySelector("#btnRefreshLocalAsr")?.addEventListener("click", () => void loadLocalVoiceCatalog());
    app.querySelectorAll<HTMLButtonElement>("[data-set-asr-default]").forEach((btn) =>
      btn.addEventListener("click", () => {
        void savePatch({ asrDefault: btn.dataset.setAsrDefault || "local:auto" }, "已设为默认识别引擎");
      }),
    );
    app.querySelectorAll<HTMLButtonElement>("[data-ask-install-asr]").forEach((btn) =>
      btn.addEventListener("click", () => {
        m.confirmInstallId = btn.dataset.askInstallAsr || "";
        render();
      }),
    );
    app.querySelector("[data-cancel-install-asr]")?.addEventListener("click", () => {
      m.confirmInstallId = "";
      render();
    });
    app.querySelectorAll<HTMLButtonElement>("[data-do-install-asr]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const modelId = btn.dataset.doInstallAsr || "";
        m.confirmInstallId = "";
        localVoiceError = "";
        render();
        try {
          await sendBgMessage({ type: "SIP_LOCAL_VOICE", action: "install", data: { model: modelId } });
          await loadLocalVoiceCatalog(true);
        } catch (e) {
          localVoiceError = e instanceof Error ? e.message : "启动安装失败";
          render();
        }
      }),
    );
  }

  // Prompt Edit 弹窗
  if (modal?.kind === "prompt-edit") {
    const pm = modal;
    app.querySelector<HTMLInputElement>("#qpTitle")?.addEventListener("input", (e) => {
      pm.title = (e.target as HTMLInputElement).value;
      pm.err = "";
    });
    app.querySelector<HTMLTextAreaElement>("#qpBody")?.addEventListener("input", (e) => {
      pm.body = (e.target as HTMLTextAreaElement).value;
      pm.err = "";
    });
    app.querySelector<HTMLInputElement>("#qpSlash")?.addEventListener("input", (e) => {
      pm.slash = (e.target as HTMLInputElement).value;
    });
    app.querySelector<HTMLInputElement>("#qpCat")?.addEventListener("input", (e) => {
      pm.category = (e.target as HTMLInputElement).value;
    });
    app.querySelectorAll<HTMLButtonElement>("[data-pick-qp-cat]").forEach((btn) =>
      btn.addEventListener("click", () => {
        pm.category = btn.dataset.pickQpCat || "";
        const inp = app.querySelector<HTMLInputElement>("#qpCat");
        if (inp) inp.value = pm.category;
      }),
    );
    app.querySelectorAll<HTMLButtonElement>("[data-pick-qp-scope]").forEach((btn) =>
      btn.addEventListener("click", () => {
        pm.scope = (btn.dataset.pickQpScope as QuickPromptScope) || "all";
        render();
      }),
    );
    app.querySelector("#qpSaveBtn")?.addEventListener("click", async () => {
      if (pm.saving) return;
      const title = pm.title.trim();
      const body = pm.body.trim();
      if (!title || !body) {
        pm.err = "请填写名称和提示词内容";
        render();
        return;
      }
      pm.saving = true;
      pm.err = "";
      render();
      const nextList = upsertQuickPromptInList(quickPrompts, {
        ...(pm.id ? { id: pm.id } : {}),
        title,
        slash: pm.slash.trim() || undefined,
        category: pm.category.trim() || undefined,
        scope: pm.scope,
        body,
        builtin: pm.builtin,
      });
      const res = await persistQuickPrompts(nextList);
      if (res?.ok) {
        modal = null;
      } else {
        pm.saving = false;
        pm.err = res?.error || "保存失败，请重试";
      }
      render();
    });
  }
}

watchQuickPrompts((items) => {
  quickPrompts = items;
  if (section === "prompts") render();
});

section = readInitialSection();
window.addEventListener("hashchange", () => {
  const nextSection = readInitialSection();
  if (section === "general" && nextSection !== "general" && recordingShortcut) {
    stopRecordingShortcut(true);
  }
  section = nextSection;
  if (section === "media") void refreshMicPermission();
  if (section === "prompts") void loadQuickPrompts(false);
  render();
});
window.addEventListener("beforeunload", () => {
  if (recordingShortcut) stopRecordingShortcut(true);
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && section === "general") {
    void refreshLiveCommands().then(() => render());
  }
});
window.addEventListener("keydown", (ev) => {
  if (recordingShortcut) {
    if (
      manualPickerOpen &&
      ev.target instanceof HTMLElement &&
      ev.target.closest("select, input, textarea")
    ) {
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.repeat) return;
    clearTimeout(recordingInterceptTimer);
    recordingInterceptTimer = undefined;
    if (ev.key === "Escape" && !ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey) {
      stopRecordingShortcut(true);
      render();
      return;
    }
    if (
      (ev.key === "Backspace" || ev.key === "Delete") &&
      !ev.metaKey &&
      !ev.ctrlKey &&
      !ev.altKey &&
      !ev.shiftKey
    ) {
      const id = recordingShortcut;
      const next = { ...(settings.customShortcuts ?? {}), [id]: "" };
      stopRecordingShortcut(true);
      void savePatch({ customShortcuts: next }, "已清空该快捷键");
      return;
    }
    const parsed = shortcutFromKeyboardEvent(ev);
    if (!parsed.ok) {
      if (parsed.ignore) {
        recordingSawModifier = true;
        recordingCapturedMain = false;
        const recBtn = app.querySelector<HTMLButtonElement>(".kbd-btn.recording");
        if (recBtn) {
          recBtn.textContent = formatModifiersPreview(ev) || "请按下组合键…";
        }
        return;
      }
      recordingCapturedMain = true;
      shortcutError = parsed.error || "不支持该组合键";
      render();
      return;
    }
    recordingCapturedMain = true;
    recordingSawModifier = false;
    commitRecordedShortcut(recordingShortcut, parsed.shortcut);
    return;
  }
  if (ev.key === "Escape" && !ev.isComposing) {
    if (modal) {
      modal = null;
      render();
    } else if (menuOpen) {
      menuOpen = false;
      render();
    }
  }
}, true);
window.addEventListener("keyup", (ev) => {
  if (!recordingShortcut || manualPickerOpen) return;
  const recBtn = app.querySelector<HTMLButtonElement>(".kbd-btn.recording");
  if (recBtn) {
    recBtn.textContent = formatModifiersPreview(ev) || "请按下组合键…";
  }
  if (
    !ev.metaKey &&
    !ev.ctrlKey &&
    !ev.altKey &&
    !ev.shiftKey &&
    recordingSawModifier &&
    !recordingCapturedMain
  ) {
    clearTimeout(recordingInterceptTimer);
    recordingInterceptTimer = window.setTimeout(() => {
      recordingInterceptTimer = undefined;
      if (recordingShortcut && !manualPickerOpen && recordingSawModifier && !recordingCapturedMain) {
        recordingSawModifier = false;
        shortcutError = "未收到按键，可能被浏览器或其他扩展占用，请换组合键或点「手动选键」";
        render();
      }
    }, 140);
  }
}, true);
window.addEventListener("blur", () => {
  if (recordingShortcut && !manualPickerOpen && recordingSawModifier && !recordingCapturedMain) {
    clearTimeout(recordingInterceptTimer);
    recordingInterceptTimer = undefined;
    recordingSawModifier = false;
    shortcutError = "该组合键可能被系统或浏览器拦截，请换组合键或点「手动选键」";
    render();
  }
});
void loadAll().then(() => {
  if (location.hash === "#shortcuts") document.getElementById("shortcuts")?.scrollIntoView({ block: "start" });
});
