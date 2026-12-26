/**
 * [INPUT]: 浏览器本地连接设置和 Sip 回环 HTTP 服务。
 * [OUTPUT]: 按旧译文核对划线更新，保留批注。提供配对、翻译、学习和剪藏接口。握手后才标记已圈定的正文。按文章编号打开剪藏。
 * [POS]: 语音只发往本机。后台请求共用认证与重连。剪藏回执不向网页传递本机文件路径。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ClipDocument, ClipResult } from "./clipReceipt.ts";
import { loadSettings, saveSettings } from "./storage.ts";
import type {
  AiCatalogResponse,
  AmbientResponse,
  BridgeStatus,
  EpubExportResponse,
  GlossaryEntry,
  LookupResponse,
  MediaTranscribeResponse,
  PageAskResponse,
  PageSummaryResponse,
  QuickPromptItem,
  ScannedWordItem,
  SentenceAnalysisResponse,
  SpotlightSearchResponse,
  TranslateEngine,
  TranslatePersona,
  VisionExplainResponse,
  VocabIndexResponse,
  VocabSpeakResponse,
  WebHighlightItem,
  WordAtlasData,
  WordMemoryTipsResponse,
} from "./types.ts";

const SENSITIVE_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^::1$/,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /\.local$/i,
  /\.internal$/i,
  /\.corp$/i,
  /(^|\.)mail\.google\.com$/i,
  /(^|\.)docs\.google\.com$/i,
  /(^|\.)outlook\.(live|office|office365)\.com$/i,
  /(^|\.)feishu\.cn$/i,
  /(^|\.)larksuite\.com$/i,
  /(^|\.)notion\.so$/i,
  /(^|\.)linear\.app$/i,
  /(^|\.)slack\.com$/i,
  /(^|\.)discord\.com$/i,
];

export function isPrivateOrSensitiveUrl(rawUrl: string): boolean {
  const clean = (rawUrl ?? "").trim();
  if (!clean) return true;
  if (/^file:/i.test(clean)) return true;
  try {
    const u = new URL(clean);
    if (u.protocol !== "http:" && u.protocol !== "https:") return true;
    const host = u.hostname.toLowerCase();
    return SENSITIVE_HOST_PATTERNS.some((re) => re.test(host));
  } catch {
    return true;
  }
}

export interface ParsedPairingCode {
  url: string;
  token: string;
}

export function normalizeBridgeUrl(raw: string): string {
  const trimmed = (raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "http://127.0.0.1:41937";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export function parsePairingCode(code: string): ParsedPairingCode | null {
  const clean = (code || "").trim();
  if (!clean) return null;
  try {
    const u = new URL(clean);
    if (u.protocol !== "sip:") return null;
    const url = u.searchParams.get("url")?.trim() ?? "";
    const token = u.searchParams.get("token")?.trim() ?? "";
    if (!url || !token) return null;
    const normalized = normalizeBridgeUrl(url);
    if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(normalized)) {
      return null;
    }
    return { url: normalized, token };
  } catch {
    return null;
  }
}

export async function autoPair(baseUrl?: string): Promise<BridgeStatus> {
  const settings = await loadSettings();
  const candidates = [
    normalizeBridgeUrl(baseUrl || settings.bridgeUrl),
    "http://127.0.0.1:41937",
  ];
  const uniqueUrls = [...new Set(candidates)];
  let lastError = "无法连接本机 Sip，请确认 Sip 已启动";

  for (const url of uniqueUrls) {
    try {
      const res = await fetch(`${url}/api/ext/auto-pair`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Sip-Extension": "1",
        },
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        lastError = (body as { error?: string }).error || `配对失败（HTTP ${res.status}）`;
        continue;
      }
      const data = (await res.json()) as {
        ok?: boolean;
        url?: string;
        token?: string;
        app?: string;
        version?: string;
        protocolVersion?: number;
      };
      if (data.ok && data.token) {
        const pairedUrl = normalizeBridgeUrl(data.url || url);
        await saveSettings({ bridgeUrl: pairedUrl, token: data.token });
        return await getBridgeStatus();
      }
    } catch {
      lastError = "未检测到本机 Sip（127.0.0.1:41937），请先打开 Sip 客户端";
    }
  }
  return { connected: false, bridgeUrl: uniqueUrls[0], error: lastError };
}

export async function applyPairingCode(code: string): Promise<BridgeStatus> {
  const parsed = parsePairingCode(code);
  if (!parsed) {
    return {
      connected: false,
      bridgeUrl: "http://127.0.0.1:41937",
      error: "连接码格式无效，请在 Sip「设置 → 外部连接」复制连接码",
    };
  }
  await saveSettings({ bridgeUrl: parsed.url, token: parsed.token });
  return await getBridgeStatus();
}

async function sipFetch<T>(
  path: string,
  init: RequestInit = {},
  allowRepair = true,
): Promise<T> {
  let settings = await loadSettings();
  if (!settings.token && allowRepair) {
    const paired = await autoPair(settings.bridgeUrl);
    if (paired.connected) {
      settings = await loadSettings();
    } else {
      throw new Error(paired.error || "未连接 Sip");
    }
  }
  const endpoint = () => {
    const base = normalizeBridgeUrl(settings.bridgeUrl);
    if (path.startsWith("/api/ext/voice/")) {
      if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(base)) throw new Error("语音仅可连接本机 Sip");
      init.redirect = "error";
    }
    return base + path;
  };
  const url = endpoint();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${settings.token}`,
    "X-Sip-Extension": "1",
    ...(init.headers as Record<string, string> | undefined),
  };

  let res = await fetch(url, { ...init, headers });
  if (res.status === 401 && allowRepair) {
    const paired = await autoPair(settings.bridgeUrl);
    if (paired.connected) {
      settings = await loadSettings();
      headers.Authorization = `Bearer ${settings.token}`;
      res = await fetch(endpoint(), {
        ...init,
        headers,
      });
    }
  }
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({})) as { error?: string; errorCode?: string };
    if (path === "/api/ext/highlight/translation") {
      if (errBody.errorCode === "translation_changed") throw new Error("译文已在别处更改，请重新选中原句。");
      if (errBody.errorCode === "highlight_missing") throw new Error("找不到这条划线，请刷新网页。");
      if (res.status === 404) throw new Error("请更新 Sip 桌面端后再试。");
    }
    if (res.status === 404 && path.startsWith("/api/ext/voice/")) throw new Error("请更新 Sip 桌面端以使用本机语音");
    throw new Error(errBody.error || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export async function getBridgeStatus(): Promise<BridgeStatus> {
  const settings = await loadSettings();
  const bridgeUrl = normalizeBridgeUrl(settings.bridgeUrl);
  try {
    const data = await sipFetch<{
      ok: boolean;
      app?: string;
      version?: string;
      protocolVersion?: number;
      capabilities?: string[];
      vocabStats?: BridgeStatus["vocabStats"];
    }>("/api/ext/handshake", { method: "GET" }, true);
    return {
      connected: Boolean(data.ok),
      bridgeUrl,
      app: data.app,
      version: data.version,
      protocolVersion: data.protocolVersion,
      capabilities: Array.isArray(data.capabilities) ? data.capabilities : [],
      vocabStats: data.vocabStats,
    };
  } catch (e) {
    return {
      connected: false,
      bridgeUrl,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

function isBridgeUnreachableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /Failed to fetch|NetworkError|fetch failed|未检测到本机 Sip|未连接 Sip|无法连接本机 Sip/i.test(
    msg,
  );
}

const OFFLINE_PRIVACY_MSG =
  "本机 Sip 未连接（已复用本机隐私策略，未向外部服务发送文本，请启动 Sip 后重试）";

export async function translateBatch(payload: {
  texts: string[];
  target?: string;
  engine?: TranslateEngine;
  persona?: TranslatePersona;
  glossary?: GlossaryEntry[];
  title?: string;
  force?: boolean;
}): Promise<{ ok: boolean; offline?: boolean; translations: string[]; engine: string; error?: string }> {
  try {
    return await sipFetch("/api/ext/translate", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  } catch (err) {
    if (isBridgeUnreachableError(err)) {
      return {
        ok: false,
        offline: true,
        translations: [],
        engine: "offline",
        error: OFFLINE_PRIVACY_MSG,
      };
    }
    throw err;
  }
}

export async function lookupText(payload: {
  text: string;
  sentence?: string;
  passage?: string;
  title?: string;
  target?: string;
  engine?: TranslateEngine;
  offlineOnly?: boolean;
  translateOnly?: boolean;
  phraseCandidates?: string[];
}): Promise<LookupResponse> {
  try {
    return await sipFetch("/api/ext/lookup", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  } catch (err) {
    if (isBridgeUnreachableError(err)) {
      return {
        ok: false,
        offline: true,
        error: OFFLINE_PRIVACY_MSG,
      };
    }
    throw err;
  }
}

export async function analyzeSentence(payload: {
  sentence: string;
  context?: string;
  title?: string;
  force?: boolean;
}): Promise<SentenceAnalysisResponse> {
  return await sipFetch("/api/ext/analyze", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function scanDifficultWords(
  text: string,
  level: string,
): Promise<{ ok: boolean; words: ScannedWordItem[]; knownCount: number }> {
  return await sipFetch("/api/ext/study/scan-words", {
    method: "POST",
    body: JSON.stringify({ text, level }),
  });
}

export async function fetchVocabIndex(includeMastered = false): Promise<VocabIndexResponse> {
  const q = includeMastered ? "?includeMastered=1" : "";
  return await sipFetch(`/api/ext/vocab/index${q}`, { method: "GET" });
}

export async function addVocabWord(payload: {
  word: string;
  surface?: string;
  ipa?: string;
  meaning?: string;
  tag?: string;
  sentence?: string;
  sentenceZh?: string;
  sourceKind?: string;
  episodeTitle?: string;
  showTitle?: string;
  sourceUrl?: string;
  start?: number;
  end?: number;
  familiarity?: number;
  thumbnail?: string;
}): Promise<{ ok: boolean; book?: { stats?: BridgeStatus["vocabStats"] } }> {
  return await sipFetch("/api/ext/vocab/add", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function setVocabFamiliarity(
  id: string,
  level: number,
): Promise<{ ok: boolean; updated?: unknown; book?: { stats?: BridgeStatus["vocabStats"] } }> {
  return await sipFetch("/api/ext/vocab/familiarity", {
    method: "POST",
    body: JSON.stringify({ id, level }),
  });
}

export async function markWordKnown(word: string): Promise<{ ok: boolean; lemma?: string }> {
  return await sipFetch("/api/ext/vocab/known", {
    method: "POST",
    body: JSON.stringify({ word }),
  });
}

export async function addHighlight(payload: {
  quoteOrig: string;
  quoteZh?: string;
  note?: string;
  sourceKind?: string;
  sourceTitle?: string;
  sourceAuthor?: string;
  sourceUrl?: string;
  timeLabel?: string;
  timestampSec?: number;
  color?: string;
  tags?: string[];
  anchorJson?: string;
  externalId?: string;
}): Promise<{ ok: boolean; deduplicated?: boolean; highlight?: WebHighlightItem }> {
  return await sipFetch("/api/ext/highlight/add", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function clipPage(page: ClipDocument): Promise<ClipResult> {
  const { clipScope, ...payload } = page;
  let scoped = false;
  if (clipScope === "article" && page.html && !page.markdown) {
    const info = await sipFetch<{ capabilities?: string[] }>("/api/ext/handshake",
      { signal: AbortSignal.timeout(2000) }).catch(() => null);
    scoped = Array.isArray(info?.capabilities) && info.capabilities.includes("scopedClipV1");
  }
  const result = await sipFetch<ClipResult>("/api/clip/ingest", {
    method: "POST",
    body: JSON.stringify({ ...payload, clipScope: scoped ? clipScope : undefined, title: page.title || page.url, openInSip: false }),
  });
  const articleId = typeof result.articleId === "string" ? result.articleId.trim() : undefined;
  return { ok: result.ok, articleId, error: result.error };
}

export async function openClippedArticle(articleId: string): Promise<ClipResult> {
  const result = await sipFetch<ClipResult>("/api/ext/clip/open", {
    method: "POST",
    body: JSON.stringify({ articleId }),
  });
  return { ok: result.ok, error: result.error };
}

export async function fetchWordAtlas(word: string): Promise<WordAtlasData> {
  return await sipFetch(`/api/ext/atlas/lookup?word=${encodeURIComponent(word)}`, {
    method: "GET",
  });
}

export async function fetchWordAtlasAudio(
  id: string,
  kind: "uk" | "us" | "ex" | "ex2",
): Promise<{ ok: boolean; dataUrl?: string; error?: string }> {
  return await sipFetch(
    `/api/ext/atlas/audio?id=${encodeURIComponent(id)}&kind=${encodeURIComponent(kind)}`,
    { method: "GET" },
  );
}

export async function fetchWordMemoryTips(
  word: string,
  sentence?: string,
  force = false,
): Promise<WordMemoryTipsResponse> {
  return await sipFetch("/api/ext/study/word-tips", {
    method: "POST",
    body: JSON.stringify({ word, sentence: sentence ?? "", force }),
  });
}

export async function fetchAmbientConnections(payload: {
  title: string;
  url?: string;
  text: string;
  limit?: number;
}): Promise<AmbientResponse> {
  return await sipFetch("/api/ext/ambient", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function fetchAiCatalog(): Promise<AiCatalogResponse> {
  return await sipFetch("/api/ext/ai/catalog", { method: "GET" });
}

export async function speakVocabWord(
  word: string,
  accent: "us" | "uk" = "us",
): Promise<VocabSpeakResponse> {
  return await sipFetch("/api/ext/vocab/speak", {
    method: "POST",
    body: JSON.stringify({ word, accent }),
  });
}

export async function summarizePage(payload: {
  title: string;
  url: string;
  text: string;
  kind?: string;
  force?: boolean;
  providerId?: string;
  model?: string;
  effort?: string;
}): Promise<PageSummaryResponse> {
  return await sipFetch("/api/ext/ai/summarize", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function askPage(payload: {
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
}): Promise<PageAskResponse> {
  return await sipFetch("/api/ext/ai/ask", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export interface AskStreamCallbacks {
  signal?: AbortSignal;
  onMeta?: (meta: { engineLabel?: string; isCli?: boolean }) => void;
  onDelta?: (delta: string) => void;
  onThink?: (delta: string) => void;
}

export async function askPageStream(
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
  },
  callbacks?: AskStreamCallbacks,
): Promise<PageAskResponse> {
  let settings = await loadSettings();
  if (!settings.token) {
    const paired = await autoPair(settings.bridgeUrl);
    if (paired.connected) settings = await loadSettings();
    else throw new Error(paired.error || "未连接 Sip");
  }
  const doFetch = (token: string) =>
    fetch(`${normalizeBridgeUrl(settings.bridgeUrl)}/api/ext/ai/ask/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        Authorization: `Bearer ${token}`,
        "X-Sip-Extension": "1",
      },
      body: JSON.stringify(payload),
      signal: callbacks?.signal,
    });

  let res = await doFetch(settings.token);
  if (res.status === 401) {
    const paired = await autoPair(settings.bridgeUrl);
    if (paired.connected) {
      settings = await loadSettings();
      res = await doFetch(settings.token);
    }
  }
  if (res.status === 404 || res.status === 405) {
    return await askPage(payload);
  }
  if (!res.ok) {
    const errJson = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: errJson.error || `请求失败（HTTP ${res.status}）` };
  }
  const ctype = (res.headers.get("content-type") || "").toLowerCase();
  if (!ctype.includes("text/event-stream") || !res.body) {
    const json = (await res.json().catch(() => ({}))) as PageAskResponse;
    return json;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let answer = "";
  let engineLabel: string | undefined;
  let isCli: boolean | undefined;
  let providerId: string | undefined;
  let model: string | undefined;
  let durationMs: number | undefined;
  let ttftMs: number | undefined;
  let cached: boolean | undefined;
  let finalResult: PageAskResponse | null = null;

  const dispatchBlock = (block: string) => {
    const lines = block.split("\n");
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    const rawData = dataLines.join("\n").trim();
    if (!rawData || rawData === "[DONE]") return;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(rawData) as Record<string, unknown>;
    } catch {
      return;
    }
    if (eventName === "meta") {
      engineLabel = typeof data.engineLabel === "string" ? data.engineLabel : engineLabel;
      isCli = typeof data.isCli === "boolean" ? data.isCli : isCli;
      providerId = typeof data.providerId === "string" ? data.providerId : providerId;
      model = typeof data.model === "string" ? data.model : model;
      callbacks?.onMeta?.({ engineLabel, isCli });
    } else if (eventName === "think") {
      const chunk = typeof data.delta === "string" ? data.delta : "";
      if (chunk) callbacks?.onThink?.(chunk);
    } else if (eventName === "delta") {
      const chunk = typeof data.delta === "string" ? data.delta : "";
      if (chunk) {
        answer += chunk;
        callbacks?.onDelta?.(chunk);
      }
    } else if (eventName === "done") {
      const finalAnswer = typeof data.answer === "string" && data.answer.trim() ? data.answer : answer.trim();
      durationMs = typeof data.durationMs === "number" ? data.durationMs : durationMs;
      ttftMs = typeof data.ttftMs === "number" ? data.ttftMs : ttftMs;
      cached = typeof data.cached === "boolean" ? data.cached : cached;
      engineLabel = typeof data.engineLabel === "string" ? data.engineLabel : engineLabel;
      isCli = typeof data.isCli === "boolean" ? data.isCli : isCli;
      providerId = typeof data.providerId === "string" ? data.providerId : providerId;
      model = typeof data.model === "string" ? data.model : model;
      finalResult = {
        ok: true,
        answer: finalAnswer,
        engineLabel,
        isCli,
        providerId,
        model,
        ttftMs,
        cached,
        durationMs,
      };
    } else if (eventName === "error") {
      finalResult = {
        ok: false,
        error: typeof data.error === "string" ? data.error : "流式生成失败",
        ...(answer.trim() ? { answer: answer.trim() } : {}),
      };
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    let sep = buffer.indexOf("\n\n");
    while (sep >= 0) {
      dispatchBlock(buffer.slice(0, sep));
      buffer = buffer.slice(sep + 2);
      sep = buffer.indexOf("\n\n");
    }
  }
  buffer += decoder.decode().replace(/\r\n/g, "\n");
  if (buffer.trim()) dispatchBlock(buffer);

  if (finalResult) return finalResult;
  if (answer.trim()) {
    return { ok: true, answer: answer.trim(), engineLabel, isCli, providerId, model, ttftMs, cached, durationMs };
  }
  return { ok: false, error: "未收到有效流式回答" };
}

/** Fire-and-forget bridge pre-warm for CLI/ACP process pools and API TLS sockets. */
export async function warmBridgeAi(payload?: {
  providerId?: string;
  model?: string;
}): Promise<boolean> {
  try {
    const settings = await loadSettings();
    if (!settings.token) return false;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3000);
    try {
      const res = await fetch(`${normalizeBridgeUrl(settings.bridgeUrl)}/api/ext/ai/warm`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${settings.token}`,
          "X-Sip-Extension": "1",
        },
        body: JSON.stringify(payload ?? {}),
        signal: ac.signal,
      });
      return res.ok;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

export async function importPdfUrl(
  url: string,
  title?: string,
): Promise<{ ok: boolean; book?: { id?: string; title?: string }; error?: string }> {
  return await sipFetch("/api/ext/pdf/import-url", {
    method: "POST",
    body: JSON.stringify({ url, title: title ?? "" }),
  });
}

export async function rateVocabWord(
  id: string,
  grade: number,
): Promise<{ ok: boolean; updated?: { card?: { scheduled_days?: number } }; book?: { stats?: BridgeStatus["vocabStats"] } }> {
  return await sipFetch("/api/ext/vocab/rate", {
    method: "POST",
    body: JSON.stringify({ id, grade }),
  });
}

export async function fetchHighlightsByUrl(
  url: string,
): Promise<{ ok: boolean; highlights: WebHighlightItem[] }> {
  return await sipFetch(`/api/ext/highlights/by-url?url=${encodeURIComponent(url)}`, {
    method: "GET",
  });
}

export async function updateHighlightNote(id: string, note: string): Promise<{ ok: boolean }> {
  return await sipFetch("/api/ext/highlight/update", {
    method: "POST",
    body: JSON.stringify({ id, note }),
  });
}

export async function updateHighlightTranslation(
  id: string, previousQuoteZh: string, quoteZh: string,
): Promise<{ ok: boolean; highlight?: WebHighlightItem }> {
  return await sipFetch("/api/ext/highlight/translation", {
    method: "POST",
    body: JSON.stringify({ id, previousQuoteZh, quoteZh }),
  });
}

export async function deleteHighlight(id: string): Promise<{ ok: boolean }> {
  return await sipFetch("/api/ext/highlight/delete", {
    method: "POST",
    body: JSON.stringify({ id }),
  });
}

export async function transcribeMediaUrl(
  url: string,
  autoTranscribe = true,
): Promise<MediaTranscribeResponse> {
  return await sipFetch("/api/ext/media/transcribe-url", {
    method: "POST",
    body: JSON.stringify({ url, autoTranscribe }),
  });
}

export async function explainWebImage(payload: {
  imageUrl?: string;
  imageDataUrl?: string;
  pageTitle?: string;
  prompt?: string;
}): Promise<VisionExplainResponse> {
  return await sipFetch("/api/ext/vision/translate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function searchKnowledge(
  query: string,
  types?: string[],
  limit = 16,
): Promise<SpotlightSearchResponse> {
  return await sipFetch("/api/ext/search", {
    method: "POST",
    body: JSON.stringify({ query, types, limit }),
  });
}

export async function openKnowledgeHitInSip(payload: {
  kind: string;
  id: string;
  sourceKind?: string;
  url?: string;
  query?: string;
}): Promise<{ ok: boolean; error?: string }> {
  return await sipFetch("/api/ext/search/open", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function exportBilingualEpub(payload: {
  title: string;
  author?: string;
  url: string;
  html: string;
  coverTheme?: string;
  addToBookshelf?: boolean;
}): Promise<EpubExportResponse> {
  return await sipFetch("/api/ext/export/epub", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function syncPushToSip(payload: {
  highlights?: unknown[];
  vocab?: unknown[];
  clips?: unknown[];
}): Promise<{
  ok: boolean;
  cursor?: number;
  pushed?: { highlights: number; vocab: number; clips: number };
  highlightIdMap?: Record<string, string>;
  vocabIdMap?: Record<string, string>;
  clipIdMap?: Record<string, string>;
  error?: string;
}> {
  return await sipFetch("/api/ext/sync/push", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function syncPullFromSip(
  since = 0,
  url?: string,
): Promise<{
  ok: boolean;
  cursor?: number;
  highlights?: WebHighlightItem[];
  vocabStats?: BridgeStatus["vocabStats"];
  error?: string;
}> {
  const params = new URLSearchParams();
  if (since > 0) params.set("since", String(since));
  if (url) params.set("url", url);
  const qs = params.toString();
  return await sipFetch(`/api/ext/sync/pull${qs ? `?${qs}` : ""}`, { method: "GET" });
}

export function localVoice(action: string, data: unknown, fromPopup = false) {
  if (!["models", "start", "progress", "stop", "recognize", "speak"].includes(action) && !(action === "install" && fromPopup)) {
    throw new Error("无法执行此语音操作");
  }
  return sipFetch("/api/ext/voice/" + action, {method:"POST",body:JSON.stringify(data ?? {})});
}

function isNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /\bHTTP 404\b/i.test(msg);
}

export async function fetchSipQuickPrompts(): Promise<{
  ok: boolean;
  initialized: boolean;
  prompts: QuickPromptItem[] | null;
  unsupported?: boolean;
  error?: string;
}> {
  try {
    return await sipFetch("/api/ext/quick-prompts", { method: "GET" });
  } catch (err) {
    if (isNotFoundError(err)) {
      return { ok: false, initialized: false, prompts: null, unsupported: true };
    }
    return {
      ok: false,
      initialized: false,
      prompts: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function saveSipQuickPrompts(prompts: QuickPromptItem[]): Promise<{
  ok: boolean;
  prompts?: QuickPromptItem[];
  unsupported?: boolean;
  error?: string;
}> {
  try {
    return await sipFetch("/api/ext/quick-prompts/save", {
      method: "POST",
      body: JSON.stringify({ prompts }),
    });
  } catch (err) {
    if (isNotFoundError(err)) {
      return { ok: false, unsupported: true };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
