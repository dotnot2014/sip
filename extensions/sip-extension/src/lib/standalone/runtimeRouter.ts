/**
 * [INPUT]: 后台请求参数、Sip 桥接状态、独立账号配置、本地存储与词典。
 * [OUTPUT]: 统一能力路由：连上 Sip 优先走桌面端（并按需触发 offlineSync）；离线时按「OAuth → 主流 API → 折叠本机模型 → 显式授权免费翻译/本地词典/Markdown 剪藏」优雅降级。
 * [POS]: background.ts 唯一的能力分发层，严禁后台轮询或多端口扫描，严格守住零静默外发红线。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ClipDocument, ClipResult } from "../clipReceipt.ts";
import {
  addHighlight,
  addVocabWord,
  analyzeSentence,
  askPage,
  askPageStream,
  clipPage,
  type AskStreamCallbacks,
  deleteHighlight,
  explainWebImage,
  fetchAiCatalog,
  fetchHighlightsByUrl,
  fetchSipQuickPrompts,
  fetchVocabIndex,
  getBridgeStatus,
  isPrivateOrSensitiveUrl,
  lookupText,
  markWordKnown,
  saveSipQuickPrompts,
  setVocabFamiliarity,
  summarizePage,
  syncPushToSip,
  translateBatch,
  updateHighlightNote,
  updateHighlightTranslation,
  warmBridgeAi,
} from "../sipBridge.ts";
import { standaloneLookup, standaloneTranslateBatch } from "../standaloneTranslate.ts";
import { loadSettings } from "../storage.ts";
import {
  DEFAULT_QUICK_PROMPTS,
  loadLocalQuickPromptsStore,
  mergeOfflineQuickPrompts,
  sanitizeQuickPrompts,
  saveLocalQuickPromptsStore,
} from "../quickPrompts.ts";
import type {
  AiCatalogResponse,
  AiScenarioId,
  AiScenarioRoute,
  BridgeStatus,
  ExtSettings,
  GlossaryEntry,
  LookupResponse,
  PageAskResponse,
  PageSummaryResponse,
  QuickPromptItem,
  QuickPromptsResponse,
  SentenceAnalysisResponse,
  TranslateEngine,
  TranslatePersona,
  VisionExplainResponse,
  VocabIndexResponse,
  WebHighlightItem,
} from "../types.ts";
import { lookupOfflineDict } from "./dict.ts";
import {
  standaloneAiAnalyzeSentence,
  standaloneAiAsk,
  standaloneAiExplainImage,
  standaloneAiLookup,
  standaloneAiSummarize,
  standaloneAiTranslateBatch,
} from "./llmClient.ts";
import {
  collectPendingSyncOps,
  getPendingSyncCount,
  localAddHighlight,
  localAddVocab,
  localDeleteHighlight,
  localEnqueueClip,
  localHighlightsByUrl,
  localMarkWordKnown,
  localSetVocabFamiliarity,
  localUpdateHighlightNote,
  localUpdateHighlightTranslation,
  localVocabIndex,
  markSyncOpsApplied,
} from "./localStore.ts";
import { clipDocumentToMarkdown, sanitizeMarkdownFilename } from "./markdownClip.ts";
import {
  STANDALONE_PROVIDER_PRESETS,
  getProviderPreset,
  isAccountUsable,
  loadStandaloneConfig,
  modeOfAccount,
  pickActiveAccount,
  upsertStandaloneAccount,
  type StandaloneMode,
  type StandaloneProviderAccount,
} from "./providers.ts";

let cachedBridge: { ts: number; status: BridgeStatus } | null = null;
const BRIDGE_CACHE_MS = 10_000;

export function invalidateBridgeCache(): void {
  cachedBridge = null;
}

function formatModeLabel(mode: StandaloneMode, active?: StandaloneProviderAccount): string {
  if (mode === "sip") return "本机 Sip";
  if (mode === "oauth") return active?.name || "授权登录";
  if (mode === "api") return active?.name || "API Key";
  if (mode === "local-llm") return active?.name || "本机模型";
  return "纯浏览器模式";
}

export async function getRuntimeStatus(force = false): Promise<BridgeStatus> {
  const now = Date.now();
  let bridge: BridgeStatus;
  if (!force && cachedBridge && now - cachedBridge.ts < BRIDGE_CACHE_MS) {
    bridge = cachedBridge.status;
  } else {
    bridge = await getBridgeStatus();
    cachedBridge = { ts: now, status: bridge };
  }
  const pending = await getPendingSyncCount();
  if (bridge.connected) {
    if (pending.total > 0 && bridge.capabilities?.includes("offlineSync")) {
      void syncLocalStoreWithSip().catch(() => {});
    }
    return {
      ...bridge,
      runtimeMode: "sip",
      runtimeLabel: "本机 Sip",
      pendingSyncCount: pending.total,
    };
  }
  const cfg = await loadStandaloneConfig();
  const active = pickActiveAccount(cfg);
  const mode = modeOfAccount(active);
  return {
    ...bridge,
    runtimeMode: mode,
    runtimeLabel: formatModeLabel(mode, active),
    pendingSyncCount: pending.total,
  };
}

async function resolveOAuthSaver(accountId: string) {
  return async (next: NonNullable<StandaloneProviderAccount["oauth"]>) => {
    await upsertStandaloneAccount(accountId, { oauth: next }, false);
  };
}

async function activeStandaloneAccount(): Promise<StandaloneProviderAccount | undefined> {
  const cfg = await loadStandaloneConfig();
  return pickActiveAccount(cfg);
}

async function findAccountForChoice(providerId?: string): Promise<StandaloneProviderAccount | undefined> {
  const cfg = await loadStandaloneConfig();
  if (providerId && providerId !== "__free__" && isAccountUsable(cfg.accounts[providerId])) {
    return cfg.accounts[providerId];
  }
  return pickActiveAccount(cfg);
}

export function resolveScenarioRoute(
  scenario: AiScenarioId,
  settings: Pick<ExtSettings, "aiScenarios" | "companionModelKey" | "companionEffort">,
): AiScenarioRoute {
  const base = settings.aiScenarios?.default ?? {};
  const specific = scenario === "default" ? {} : (settings.aiScenarios?.[scenario] ?? {});
  let providerId = specific.providerId || base.providerId || "";
  let model = specific.model || (specific.providerId ? "" : base.model || "");
  let effort = specific.effort || base.effort || "";
  if (scenario === "ask" && !specific.providerId && !specific.model && settings.companionModelKey) {
    const [p, m] = settings.companionModelKey.split("::");
    if (p) {
      providerId = p;
      model = m || "";
    }
    if (!effort && settings.companionEffort) effort = settings.companionEffort;
  }
  return {
    providerId: providerId || undefined,
    model: model || undefined,
    effort: effort || undefined,
  };
}

export async function syncLocalStoreWithSip(): Promise<{
  ok: boolean;
  pushed: number;
  error?: string;
}> {
  const pending = await collectPendingSyncOps();
  const qpLocal = await loadLocalQuickPromptsStore();
  if (qpLocal.dirty) {
    void routedQuickPromptsGet(false).catch(() => {});
  }
  const total = pending.highlights.length + pending.vocab.length + pending.clips.length;
  if (total === 0) return { ok: true, pushed: 0 };
  try {
    const res = await syncPushToSip({
      highlights: pending.highlights,
      vocab: pending.vocab,
      clips: pending.clips.map((c) => ({
        id: c.id,
        url: c.url,
        title: c.title,
        html: c.html,
        markdown: c.markdown,
        author: c.author,
        siteName: c.siteName,
        excerpt: c.excerpt,
      })),
    });
    if (!res.ok) return { ok: false, pushed: 0, error: res.error || "同步失败" };
    await markSyncOpsApplied({
      highlightIdMap: res.highlightIdMap,
      vocabIdMap: res.vocabIdMap,
      clipIdMap: res.clipIdMap,
    });
    return { ok: true, pushed: total };
  } catch (err) {
    return { ok: false, pushed: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function routedTranslateBatch(payload: {
  texts: string[];
  target?: string;
  engine?: TranslateEngine;
  persona?: TranslatePersona;
  glossary?: GlossaryEntry[];
  title?: string;
  force?: boolean;
  pageUrl?: string;
}): Promise<{
  ok: boolean;
  offline?: boolean;
  standalone?: boolean;
  errorCode?: string;
  translations: string[];
  engine: string;
  error?: string;
}> {
  const status = await getRuntimeStatus();
  if (status.connected) {
    return await translateBatch(payload);
  }
  if (payload.pageUrl && isPrivateOrSensitiveUrl(payload.pageUrl)) {
    return {
      ok: false,
      offline: true,
      standalone: true,
      translations: [],
      engine: "privacy-blocked",
      error: "当前页面属于内网或敏感站点，已阻止向外发送文本。",
    };
  }
  const settings = await loadSettings();
  const route = resolveScenarioRoute("translate", settings);
  const active =
    route.providerId === "__free__"
      ? undefined
      : await findAccountForChoice(route.providerId);
  if (active && payload.engine === "ai") {
    const res = await standaloneAiTranslateBatch({
      account: active,
      model: route.model,
      texts: payload.texts,
      target: payload.target,
      persona: payload.persona,
      title: payload.title,
      onSaveOAuth: await resolveOAuthSaver(active.id),
    });
    return { ...res, standalone: true };
  }
  if (settings.standaloneOnlineTranslateConsent && (payload.engine !== "ai" || !active)) {
    const res = await standaloneTranslateBatch(payload.texts, payload.target || "zh-CN");
    return { ...res, standalone: true };
  }
  if (active && route.providerId !== "__free__") {
    const res = await standaloneAiTranslateBatch({
      account: active,
      model: route.model,
      texts: payload.texts,
      target: payload.target,
      persona: payload.persona,
      title: payload.title,
      onSaveOAuth: await resolveOAuthSaver(active.id),
    });
    return { ...res, standalone: true };
  }
  return {
    ok: false,
    offline: true,
    standalone: true,
    errorCode: "consent_required",
    translations: [],
    engine: "consent-required",
    error: "未检测到本机 Sip。启用免费在线翻译会将网页文本发送至外部翻译服务，请确认后继续，或在设置中登录 ChatGPT / 配置 API Key。",
  };
}

export async function routedLookup(payload: {
  text: string;
  sentence?: string;
  passage?: string;
  title?: string;
  target?: string;
  engine?: TranslateEngine;
  offlineOnly?: boolean;
  translateOnly?: boolean;
  phraseCandidates?: string[];
  pageUrl?: string;
}): Promise<LookupResponse & { standalone?: boolean }> {
  // Fast path: skip IndexedDB pending-sync check when bridge cache is fresh and connected
  if (cachedBridge && Date.now() - cachedBridge.ts < BRIDGE_CACHE_MS && cachedBridge.status.connected) {
    return await lookupText(payload);
  }
  const status = await getRuntimeStatus();
  if (status.connected) {
    return await lookupText(payload);
  }
  const clean = (payload.text || "").trim();
  const isSingleWord = /^[A-Za-z][A-Za-z'-]{0,36}$/.test(clean) && !payload.translateOnly;
  const dictHit = isSingleWord ? lookupOfflineDict(clean) : null;
  if (payload.offlineOnly && dictHit) {
    return {
      ok: true,
      mode: "lookup",
      engine: "offline-dict",
      engineLabel: "扩展离线词典",
      term: clean,
      lemma: dictHit.lemma,
      phonetic: dictHit.ipa,
      meaning: dictHit.meaning,
      translation: dictHit.meaning,
      original: clean,
      dict: dictHit,
      standalone: true,
    };
  }
  if (payload.pageUrl && isPrivateOrSensitiveUrl(payload.pageUrl)) {
    if (dictHit) {
      return {
        ok: true,
        mode: "lookup",
        engine: "offline-dict",
        engineLabel: "扩展离线词典",
        term: clean,
        lemma: dictHit.lemma,
        phonetic: dictHit.ipa,
        meaning: dictHit.meaning,
        translation: dictHit.meaning,
        original: clean,
        dict: dictHit,
        standalone: true,
      };
    }
    return {
      ok: false,
      offline: true,
      standalone: true,
      error: "当前页面为敏感站点，已阻止外发。",
    };
  }
  const settings = await loadSettings();
  const route = resolveScenarioRoute("translate", settings);
  const active =
    route.providerId === "__free__"
      ? undefined
      : await findAccountForChoice(route.providerId);
  if (active && (!dictHit || payload.engine === "ai" || !isSingleWord)) {
    try {
      const aiRes = await standaloneAiLookup({
        account: active,
        model: route.model,
        text: clean,
        sentence: payload.sentence,
        target: payload.target,
        onSaveOAuth: await resolveOAuthSaver(active.id),
      });
      return { ...aiRes, dict: dictHit ?? undefined, standalone: true };
    } catch {
      if (dictHit) {
        return {
          ok: true,
          mode: "lookup",
          engine: "offline-dict",
          engineLabel: "扩展离线词典",
          lemma: dictHit.lemma,
          phonetic: dictHit.ipa,
          meaning: dictHit.meaning,
          translation: dictHit.meaning,
          original: clean,
          dict: dictHit,
          standalone: true,
        };
      }
    }
  }
  if (dictHit) {
    return {
      ok: true,
      mode: "lookup",
      engine: "offline-dict",
      engineLabel: "扩展离线词典",
      term: clean,
      lemma: dictHit.lemma,
      phonetic: dictHit.ipa,
      meaning: dictHit.meaning,
      translation: dictHit.meaning,
      original: clean,
      dict: dictHit,
      standalone: true,
    };
  }
  if (settings.standaloneOnlineTranslateConsent) {
    const gtx = await standaloneLookup(clean, payload.target || "zh-CN");
    return { ...gtx, engineLabel: "免费在线翻译（独立模式）", standalone: true };
  }
  return {
    ok: false,
    offline: true,
    standalone: true,
    errorCode: "consent_required",
    error: "未连接 Sip：允许启用免费在线翻译（文本将发往外部服务）？",
  };
}

export async function routedFetchAiCatalog(): Promise<AiCatalogResponse & { standalone?: boolean; agyNeedsSip?: boolean }> {
  const status = await getRuntimeStatus();
  if (status.connected) {
    return await fetchAiCatalog();
  }
  const cfg = await loadStandaloneConfig();
  const providers: AiCatalogResponse["providers"] = [];
  for (const preset of STANDALONE_PROVIDER_PRESETS) {
    const acc = cfg.accounts[preset.id];
    const usable = isAccountUsable(acc);
    if (!usable) continue;
    providers.push({
      id: preset.id,
      name: acc?.name || preset.name,
      group: preset.tier === "oauth" ? "oauth" : preset.tier === "local" ? "local" : "cloud",
      protocol: preset.protocol,
      model: acc?.model || preset.defaultModel,
      models: [
        ...new Set(
          [acc?.model || "", ...(acc?.fetchedModels ?? []), ...preset.models.map((m) => m.id)].filter(Boolean),
        ),
      ],
      needsKey: preset.keyRequired,
      hasKey: usable,
    });
  }
  const active = pickActiveAccount(cfg);
  return {
    ok: true,
    standalone: true,
    agyNeedsSip: true,
    defaultProvider: active?.id ?? "",
    defaultModel: active?.model ?? "",
    chatProvider: active?.id ?? "",
    chatModel: active?.model ?? "",
    totalSupportedClis: 0,
    localAgents: [],
    providers,
  };
}

export async function routedSummarize(payload: {
  title: string;
  url: string;
  text: string;
  kind?: string;
  force?: boolean;
  providerId?: string;
  model?: string;
  effort?: string;
}): Promise<PageSummaryResponse> {
  const status = await getRuntimeStatus();
  const settings = await loadSettings();
  const route = resolveScenarioRoute("summarize", settings);
  const providerId = payload.providerId || route.providerId;
  const model = payload.model || route.model;
  const effort = payload.effort || route.effort;
  if (status.connected) {
    return await summarizePage({ ...payload, providerId, model, effort });
  }
  if (isPrivateOrSensitiveUrl(payload.url)) {
    return { ok: false, error: "当前页面属于敏感站点，已阻止外发至云端模型。" };
  }
  const acc = await findAccountForChoice(providerId);
  if (!acc) {
    return { ok: false, error: "provider_required" };
  }
  return await standaloneAiSummarize({
    account: acc,
    model,
    title: payload.title,
    url: payload.url,
    text: payload.text,
    onSaveOAuth: await resolveOAuthSaver(acc.id),
  });
}

export async function routedAsk(payload: {
  title: string;
  url: string;
  text: string;
  question: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  providerId?: string;
  model?: string;
  effort?: string;
  personaPrompt?: string;
  globalPrompt?: string;
  extraContexts?: Array<{ label: string; quote: string }>;
  images?: Array<{ label: string; dataUrl: string }>;
}): Promise<PageAskResponse> {
  const status = await getRuntimeStatus();
  const settings = await loadSettings();
  const route = resolveScenarioRoute("ask", settings);
  const providerId = payload.providerId || route.providerId;
  const model = payload.model || route.model;
  const effort = payload.effort || route.effort;
  if (status.connected && !payload.images?.length) {
    return await askPage({ ...payload, providerId, model, effort });
  }
  if (isPrivateOrSensitiveUrl(payload.url)) {
    return { ok: false, error: "当前页面属于敏感站点，已阻止外发至云端模型。" };
  }
  const acc = await findAccountForChoice(providerId);
  if (acc) {
    return await standaloneAiAsk({
      account: acc,
      model,
      title: payload.title,
      url: payload.url,
      text: payload.text,
      question: payload.question,
      history: payload.history,
      personaPrompt: payload.personaPrompt,
      globalPrompt: payload.globalPrompt,
      extraContexts: payload.extraContexts,
      images: payload.images,
      onSaveOAuth: await resolveOAuthSaver(acc.id),
    });
  }
  if (status.connected) return await askPage({ ...payload, providerId, model, effort });
  return { ok: false, error: "provider_required" };
}

export async function routedAskStream(
  payload: {
    title: string;
    url: string;
    text: string;
    question: string;
    history?: Array<{ role: "user" | "assistant"; content: string }>;
    providerId?: string;
    model?: string;
    effort?: string;
    personaPrompt?: string;
    globalPrompt?: string;
    extraContexts?: Array<{ label: string; quote: string }>;
    images?: Array<{ label: string; dataUrl: string }>;
  },
  callbacks?: AskStreamCallbacks,
): Promise<PageAskResponse> {
  const settings = await loadSettings();
  const route = resolveScenarioRoute("ask", settings);
  const providerId = payload.providerId || route.providerId;
  const model = payload.model || route.model;
  const effort = payload.effort || route.effort;

  // Stale-while-revalidate: if Sip was connected recently, start streaming immediately without
  // blocking on a round-trip health check; refresh bridge status silently in background.
  if (cachedBridge?.status.connected && !payload.images?.length) {
    if (Date.now() - cachedBridge.ts >= BRIDGE_CACHE_MS) {
      void getRuntimeStatus(true).catch(() => {});
    }
    let emitted = false;
    try {
      const res = await askPageStream(
        { ...payload, providerId, model, effort },
        {
          ...callbacks,
          onDelta: (chunk) => {
            emitted = true;
            callbacks?.onDelta?.(chunk);
          },
          onThink: (chunk) => {
            emitted = true;
            callbacks?.onThink?.(chunk);
          },
        },
      );
      if (res.ok || emitted || callbacks?.signal?.aborted) return res;
    } catch {
      if (emitted || callbacks?.signal?.aborted) {
        return { ok: false, error: "连接中断，请重试" };
      }
      invalidateBridgeCache();
    }
  }

  const status = await getRuntimeStatus();
  if (status.connected && !payload.images?.length) {
    return await askPageStream({ ...payload, providerId, model, effort }, callbacks);
  }
  if (isPrivateOrSensitiveUrl(payload.url)) {
    return { ok: false, error: "当前页面属于敏感站点，已阻止外发至云端模型。" };
  }
  const acc = await findAccountForChoice(providerId);
  if (acc) {
    return await standaloneAiAsk({
      account: acc,
      model,
      title: payload.title,
      url: payload.url,
      text: payload.text,
      question: payload.question,
      history: payload.history,
      personaPrompt: payload.personaPrompt,
      globalPrompt: payload.globalPrompt,
      extraContexts: payload.extraContexts,
      images: payload.images,
      signal: callbacks?.signal,
      onMeta: callbacks?.onMeta,
      onDelta: callbacks?.onDelta,
      onThink: callbacks?.onThink,
      onSaveOAuth: await resolveOAuthSaver(acc.id),
    });
  }
  if (status.connected) {
    return await askPageStream({ ...payload, providerId, model, effort }, callbacks);
  }
  return { ok: false, error: "provider_required" };
}

let lastWarmAt = 0;
let lastWarmKey = "";

export async function routedWarmAi(payload?: {
  providerId?: string;
  model?: string;
}): Promise<{ ok: boolean }> {
  const key = `${payload?.providerId ?? ""}|${payload?.model ?? ""}`;
  const now = Date.now();
  if (key === lastWarmKey && now - lastWarmAt < 5000) return { ok: true };
  lastWarmKey = key;
  lastWarmAt = now;
  const status = await getRuntimeStatus();
  if (status.connected) {
    const ok = await warmBridgeAi(payload);
    return { ok };
  }
  const acc = await findAccountForChoice(payload?.providerId);
  if (acc?.baseUrl) {
    try {
      const origin = new URL(acc.baseUrl).origin;
      void fetch(origin, { method: "HEAD", mode: "no-cors" }).catch(() => {});
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }
  return { ok: false };
}

export async function routedAnalyze(payload: {
  sentence: string;
  context?: string;
  title?: string;
  force?: boolean;
}): Promise<SentenceAnalysisResponse> {
  const status = await getRuntimeStatus();
  if (status.connected) return await analyzeSentence(payload);
  const settings = await loadSettings();
  const route = resolveScenarioRoute("analyze", settings);
  const acc = await findAccountForChoice(route.providerId);
  if (!acc) return { ok: false, error: "请先在设置中登录 ChatGPT 或配置 DeepSeek / Gemini API Key。" };
  return await standaloneAiAnalyzeSentence({
    account: acc,
    model: route.model,
    sentence: payload.sentence,
    context: payload.context,
    onSaveOAuth: await resolveOAuthSaver(acc.id),
  });
}

export async function routedExplainImage(payload: {
  imageUrl?: string;
  imageDataUrl?: string;
  pageTitle?: string;
  prompt?: string;
}): Promise<VisionExplainResponse> {
  const status = await getRuntimeStatus();
  if (status.connected) return await explainWebImage(payload);
  const settings = await loadSettings();
  const route = resolveScenarioRoute("vision", settings);
  const acc = await findAccountForChoice(route.providerId);
  if (!acc || !payload.imageDataUrl) {
    return { ok: false, error: "未连接 Sip。请在设置中配置支持读图的独立模型（如 ChatGPT / Gemini / OpenAI）。" };
  }
  return await standaloneAiExplainImage({
    account: acc,
    model: route.model,
    imageDataUrl: payload.imageDataUrl,
    pageTitle: payload.pageTitle,
    prompt: payload.prompt,
    onSaveOAuth: await resolveOAuthSaver(acc.id),
  });
}

export async function routedVocabIndex(includeMastered = false): Promise<VocabIndexResponse> {
  const status = await getRuntimeStatus();
  if (status.connected) return await fetchVocabIndex(includeMastered);
  return await localVocabIndex(includeMastered);
}

export async function routedVocabAdd(payload: Parameters<typeof addVocabWord>[0]) {
  const status = await getRuntimeStatus();
  if (status.connected) return await addVocabWord(payload);
  return await localAddVocab(payload);
}

export async function routedVocabFamiliarity(id: string, level: number) {
  const status = await getRuntimeStatus();
  if (status.connected) return await setVocabFamiliarity(id, level);
  return await localSetVocabFamiliarity(id, level);
}

export async function routedVocabKnown(word: string) {
  const status = await getRuntimeStatus();
  if (status.connected) return await markWordKnown(word);
  return await localMarkWordKnown(word);
}

export async function routedHighlightsByUrl(url: string): Promise<{ ok: boolean; highlights: WebHighlightItem[] }> {
  const status = await getRuntimeStatus();
  if (status.connected) return await fetchHighlightsByUrl(url);
  return await localHighlightsByUrl(url);
}

export async function routedHighlightAdd(payload: Parameters<typeof addHighlight>[0]) {
  const status = await getRuntimeStatus();
  if (status.connected) return await addHighlight(payload);
  return await localAddHighlight(payload);
}

export async function routedHighlightUpdate(id: string, note: string) {
  const status = await getRuntimeStatus();
  if (status.connected) return await updateHighlightNote(id, note);
  return await localUpdateHighlightNote(id, note);
}

export async function routedHighlightTranslation(id: string, previousQuoteZh: string, quoteZh: string) {
  const status = await getRuntimeStatus();
  if (status.connected) return await updateHighlightTranslation(id, previousQuoteZh, quoteZh);
  return await localUpdateHighlightTranslation(id, previousQuoteZh, quoteZh);
}

export async function routedHighlightDelete(id: string) {
  const status = await getRuntimeStatus();
  if (status.connected) return await deleteHighlight(id);
  return await localDeleteHighlight(id);
}

export async function routedClipIngest(doc: ClipDocument): Promise<ClipResult & { standalone?: boolean; markdown?: string; filename?: string }> {
  // 若已存在本机令牌，优先直连 Sip 剪藏（省去多余握手往返），仅在断连时回退独立 Markdown 暂存。
  const settings = await loadSettings();
  if (settings.token) {
    try {
      const res = await clipPage(doc);
      if (res.ok || !/Failed to fetch|NetworkError|fetch failed|未检测到本机 Sip|未连接 Sip|无法连接本机 Sip/i.test(res.error || "")) {
        return res;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? "");
      if (!/Failed to fetch|NetworkError|fetch failed|未检测到本机 Sip|未连接 Sip|无法连接本机 Sip/i.test(msg)) {
        return { ok: false, error: msg };
      }
    }
  }
  const hlRes = await localHighlightsByUrl(doc.url);
  const markdown = clipDocumentToMarkdown(doc, hlRes.highlights);
  const filename = sanitizeMarkdownFilename(doc.title || doc.url);
  await localEnqueueClip(doc, markdown);
  return {
    ok: true,
    standalone: true,
    markdown,
    filename,
  };
}

export function getPresetBadgeHint(providerId: string): string {
  return getProviderPreset(providerId)?.name ?? providerId;
}

export async function routedQuickPromptsGet(force = false): Promise<QuickPromptsResponse> {
  const local = await loadLocalQuickPromptsStore();
  const fallbackItems = local.hasStored
    ? local.items
    : DEFAULT_QUICK_PROMPTS.map((x) => ({ ...x }));
  const status = await getRuntimeStatus(force);
  if (status.connected) {
    const res = await fetchSipQuickPrompts();
    if (res.ok) {
      if (local.dirty) {
        const merged =
          res.initialized && Array.isArray(res.prompts)
            ? mergeOfflineQuickPrompts(local.items, res.prompts)
            : sanitizeQuickPrompts(local.items);
        const saved = await saveSipQuickPrompts(merged);
        if (saved.ok) {
          const finalList = Array.isArray(saved.prompts) ? saved.prompts : merged;
          await saveLocalQuickPromptsStore(finalList, false);
          return { ok: true, synced: true, prompts: finalList };
        }
        return { ok: true, synced: false, prompts: merged };
      }
      if (res.initialized && Array.isArray(res.prompts)) {
        const clean = sanitizeQuickPrompts(res.prompts);
        await saveLocalQuickPromptsStore(clean, false);
        return { ok: true, synced: true, prompts: clean };
      }
      return { ok: true, synced: true, prompts: fallbackItems };
    }
    if (res.unsupported) {
      return { ok: true, synced: false, unsupported: true, prompts: fallbackItems };
    }
    return {
      ok: true,
      synced: false,
      prompts: fallbackItems,
      ...(res.error ? { error: res.error } : {}),
    };
  }
  return { ok: true, synced: false, offline: true, prompts: fallbackItems };
}

export async function routedQuickPromptsSave(
  prompts: QuickPromptItem[],
): Promise<QuickPromptsResponse> {
  const clean = sanitizeQuickPrompts(prompts);
  const status = await getRuntimeStatus();
  if (status.connected) {
    const res = await saveSipQuickPrompts(clean);
    if (res.ok) {
      const finalList = Array.isArray(res.prompts) ? sanitizeQuickPrompts(res.prompts) : clean;
      await saveLocalQuickPromptsStore(finalList, false);
      return { ok: true, synced: true, prompts: finalList };
    }
    await saveLocalQuickPromptsStore(clean, true);
    return {
      ok: true,
      synced: false,
      ...(res.unsupported ? { unsupported: true } : {}),
      ...(res.error ? { error: res.error } : {}),
      prompts: clean,
    };
  }
  await saveLocalQuickPromptsStore(clean, true);
  return { ok: true, synced: false, offline: true, prompts: clean };
}
