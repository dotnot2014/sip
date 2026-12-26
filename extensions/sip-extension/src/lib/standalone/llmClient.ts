/**
 * [INPUT]: 独立厂商账号（OAuth/API/Ollama）、系统提示词、多模态消息与业务调用参数。
 * [OUTPUT]: 五协议请求构建、流式响应解析、多模态图片打包与对齐 Sip 现有返回结构的翻译/查词/伴读/摘要/识图函数。
 * [POS]: 剥离吸收自乔木剪藏 chat-llm.ts & chat-content.ts，零 DOM/UI 依赖，仅在后台调用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type {
  LookupResponse,
  PageAskResponse,
  PageSummaryResponse,
  SentenceAnalysisResponse,
  TranslatePersona,
  VisionExplainResponse,
  WordMemoryTipsResponse,
} from "../types.ts";
import {
  buildOAuthResponsesRequest,
  freshOAuthToken,
  parseResponsesDelta,
  type ChatTurn,
} from "./oauth.ts";
import { getProviderPreset, type StandaloneProtocol, type StandaloneProviderAccount } from "./providers.ts";

export function normalizeOpenAIChatEndpoint(raw: string): string {
  const url = new URL(raw.trim());
  const pathname = url.pathname.replace(/\/+$/, "");
  if (/\/(?:chat\/completions|responses|messages|completions)$/.test(pathname)) {
    url.pathname = pathname;
    return url.href;
  }
  const base = pathname && pathname !== "/" ? pathname : "/v1";
  url.pathname = `${base}/chat/completions`;
  return url.href;
}

function splitDataUrl(dataUrl: string): { mime: string; data: string } {
  const m = dataUrl.match(/^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i);
  if (!m) return { mime: "image/jpeg", data: dataUrl };
  return { mime: m[1]!, data: m[2]! };
}

function formatOpenAIContent(turn: ChatTurn): unknown {
  if (!turn.images?.length) return turn.content;
  const parts: Array<Record<string, unknown>> = [{ type: "text", text: turn.content }];
  for (const img of turn.images) {
    parts.push({ type: "text", text: img.label });
    parts.push({ type: "image_url", image_url: { url: img.dataUrl } });
  }
  return parts;
}

function formatAnthropicContent(turn: ChatTurn): unknown {
  if (!turn.images?.length) return turn.content;
  const parts: Array<Record<string, unknown>> = [{ type: "text", text: turn.content }];
  for (const img of turn.images) {
    const { mime, data } = splitDataUrl(img.dataUrl);
    parts.push({ type: "text", text: img.label });
    parts.push({ type: "image", source: { type: "base64", media_type: mime, data } });
  }
  return parts;
}

function formatGeminiParts(turn: ChatTurn): Array<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = [{ text: turn.content }];
  if (turn.images?.length) {
    for (const img of turn.images) {
      const { mime, data } = splitDataUrl(img.dataUrl);
      parts.push({ text: img.label });
      parts.push({ inline_data: { mime_type: mime, data } });
    }
  }
  return parts;
}

export function buildProviderRequest(
  account: StandaloneProviderAccount,
  model: string,
  system: string,
  messages: ChatTurn[],
  stream = true,
): { url: string; init: RequestInit; protocol: StandaloneProtocol } {
  if (account.oauth?.access) {
    const req = buildOAuthResponsesRequest(account.oauth, model, system, messages);
    return { ...req, protocol: "responses" };
  }

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const protocol = account.protocol;
  const nameLower = (account.name + " " + account.id).toLowerCase();

  if (protocol === "gemini") {
    const cleanModel = encodeURIComponent(model.replace(/^models\//, ""));
    const base = account.baseUrl.replace(/\/+$/, "").replace(/\/models\/.*$/, "");
    const endpoint = stream ? "streamGenerateContent?alt=sse" : "generateContent";
    const url = `${base || "https://generativelanguage.googleapis.com/v1beta"}/models/${cleanModel}:${endpoint}`;
    if (account.apiKey) headers["X-goog-api-key"] = account.apiKey;
    return {
      url,
      protocol,
      init: {
        method: "POST",
        headers,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: messages.map((m) => ({
            role: m.role === "assistant" ? "model" : "user",
            parts: formatGeminiParts(m),
          })),
          generationConfig: { maxOutputTokens: 4096 },
        }),
      },
    };
  }

  if (protocol === "anthropic") {
    headers["x-api-key"] = account.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    headers["anthropic-dangerous-direct-browser-access"] = "true";
    return {
      url: account.baseUrl || "https://api.anthropic.com/v1/messages",
      protocol,
      init: {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          max_tokens: 4096,
          system,
          messages: messages.map((m) => ({ role: m.role, content: formatAnthropicContent(m) })),
          stream,
        }),
      },
    };
  }

  if (protocol === "ollama") {
    return {
      url: account.baseUrl || "http://127.0.0.1:11434/api/chat",
      protocol,
      init: {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: system },
            ...messages.map((m) => ({
              role: m.role,
              content: m.content + (m.images?.length ? "\n" + m.images.map((i) => i.label).join("\n") : ""),
              ...(m.images?.length ? { images: m.images.map((i) => splitDataUrl(i.dataUrl).data) } : {}),
            })),
          ],
          stream,
          options: { num_ctx: 32768 },
        }),
      },
    };
  }

  if (protocol === "responses") {
    if (account.apiKey) headers.Authorization = `Bearer ${account.apiKey}`;
    return {
      url: account.baseUrl,
      protocol,
      init: {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          instructions: system,
          input: messages.map((m) => ({
            type: "message",
            role: m.role,
            content: [{ type: m.role === "assistant" ? "output_text" : "input_text", text: m.content }],
          })),
          stream,
          store: false,
        }),
      },
    };
  }

  // OpenAI compatible
  const url = normalizeOpenAIChatEndpoint(account.baseUrl);
  if (account.apiKey) headers.Authorization = `Bearer ${account.apiKey}`;
  const isDeepseek = nameLower.includes("deepseek");
  return {
    url,
    protocol: "openai",
    init: {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          ...messages.map((m) => ({ role: m.role, content: formatOpenAIContent(m) })),
        ],
        stream,
        ...(isDeepseek ? { thinking: { type: "disabled" } } : {}),
      }),
    },
  };
}

export interface ParsedStreamChunk {
  delta: string;
  think: string;
}

export function parseStreamChunk(protocol: StandaloneProtocol, line: string): ParsedStreamChunk {
  const trimmed = line.trim();
  if (!trimmed) return { delta: "", think: "" };
  if (protocol === "responses") {
    const rawResp = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : "";
    if (rawResp && rawResp !== "[DONE]") {
      try {
        const data = JSON.parse(rawResp) as Record<string, unknown>;
        if (data.type === "response.reasoning_summary_text.delta" && typeof data.delta === "string") {
          return { delta: "", think: data.delta };
        }
      } catch {
        // fall through to standard parser
      }
    }
    return { delta: parseResponsesDelta(trimmed), think: "" };
  }
  const raw = protocol === "ollama" ? trimmed : trimmed.startsWith("data:") ? trimmed.slice(5).trim() : "";
  if (!raw || raw === "[DONE]") return { delta: "", think: "" };
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    if (protocol === "anthropic") {
      if (data.type === "content_block_delta") {
        const delta = data.delta as { type?: string; text?: string; thinking?: string } | undefined;
        if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
          return { delta: "", think: delta.thinking };
        }
        return { delta: typeof delta?.text === "string" ? delta.text : "", think: "" };
      }
      return { delta: "", think: "" };
    }
    if (protocol === "gemini") {
      const candidates = data.candidates as Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }> | undefined;
      let delta = "";
      let think = "";
      for (const p of candidates?.[0]?.content?.parts ?? []) {
        if (typeof p.text !== "string") continue;
        if (p.thought) think += p.text;
        else delta += p.text;
      }
      return { delta, think };
    }
    if (protocol === "ollama") {
      const msg = data.message as { content?: string; thinking?: string } | undefined;
      return {
        delta: typeof msg?.content === "string" ? msg.content : "",
        think: typeof msg?.thinking === "string" ? msg.thinking : "",
      };
    }
    const choices = data.choices as Array<{
      delta?: { content?: string; reasoning_content?: string; reasoning?: string };
      message?: { content?: string; reasoning_content?: string; reasoning?: string };
    }> | undefined;
    const d = choices?.[0]?.delta;
    const m = choices?.[0]?.message;
    const think = d?.reasoning_content ?? d?.reasoning ?? m?.reasoning_content ?? m?.reasoning ?? "";
    const delta = d?.content ?? m?.content ?? "";
    return {
      delta: typeof delta === "string" ? delta : "",
      think: typeof think === "string" ? think : "",
    };
  } catch {
    return { delta: "", think: "" };
  }
}

export function parseStreamLine(protocol: StandaloneProtocol, line: string): string {
  return parseStreamChunk(protocol, line).delta;
}

export async function callStandaloneLlm(opts: {
  account: StandaloneProviderAccount;
  model?: string;
  system: string;
  messages: ChatTurn[];
  signal?: AbortSignal;
  onMeta?: (meta: { engineLabel: string; isCli: boolean }) => void;
  onDelta?: (delta: string) => void;
  onThink?: (delta: string) => void;
  onSaveOAuth?: (next: NonNullable<StandaloneProviderAccount["oauth"]>) => Promise<void>;
}): Promise<{ text: string; thinking: string; model: string; durationMs: number }> {
  const started = Date.now();
  let account = opts.account;
  if (account.oauth && opts.onSaveOAuth) {
    const fresh = await freshOAuthToken(account.oauth, opts.onSaveOAuth);
    account = { ...account, oauth: fresh };
  }
  const model = (opts.model || account.model || "").trim();
  if (!model) throw new Error(`${account.name} 未选择模型，请在设置页填写或选择模型。`);

  opts.onMeta?.({ engineLabel: `${account.name} · ${model}`, isCli: false });

  const { url, init, protocol } = buildProviderRequest(account, model, opts.system, opts.messages, true);
  const res = await fetch(url, { ...init, signal: opts.signal });
  if (!res.ok) {
    const bodyText = (await res.text().catch(() => "")).slice(0, 260);
    if (protocol === "ollama" && res.status === 403) {
      throw new Error(
        "Ollama 拒绝了来自浏览器扩展的请求（HTTP 403）。请在终端设置 OLLAMA_ORIGINS=\"chrome-extension://*\" 并重启 Ollama。",
      );
    }
    if (opts.messages.some((m) => m.images?.length) && [400, 413, 415, 422].includes(res.status)) {
      throw new Error(`当前模型拒绝了图片请求（${account.name} ${res.status}），请减少图片或切换支持读图的模型。`);
    }
    throw new Error(`${account.name} 请求失败（HTTP ${res.status}）${bodyText ? `：${bodyText}` : ""}`);
  }
  if (!res.body) throw new Error(`${account.name} 返回了空响应`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let thinking = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const chunk = parseStreamChunk(protocol, line);
      if (chunk.think) {
        thinking += chunk.think;
        opts.onThink?.(chunk.think);
      }
      if (chunk.delta) {
        text += chunk.delta;
        opts.onDelta?.(chunk.delta);
      }
    }
  }
  if (buffer.trim()) {
    const chunk = parseStreamChunk(protocol, buffer);
    if (chunk.think) {
      thinking += chunk.think;
      opts.onThink?.(chunk.think);
    }
    if (chunk.delta) {
      text += chunk.delta;
      opts.onDelta?.(chunk.delta);
    }
  }
  return { text: text.trim(), thinking: thinking.trim(), model, durationMs: Date.now() - started };
}

export function buildModelsListRequest(
  account: StandaloneProviderAccount,
): { url: string; init: RequestInit; protocol: StandaloneProtocol } {
  const headers: Record<string, string> = {};
  const protocol = account.protocol;
  const rawBase = account.baseUrl.trim();

  if (protocol === "ollama") {
    const parsed = new URL(rawBase || "http://127.0.0.1:11434/api/chat");
    return {
      url: `${parsed.origin}/api/tags`,
      protocol,
      init: { method: "GET", headers },
    };
  }

  if (protocol === "gemini") {
    const base = (rawBase || "https://generativelanguage.googleapis.com/v1beta")
      .replace(/\/+$/, "")
      .replace(/\/models(?:\/.*)?$/, "");
    if (account.apiKey) headers["X-goog-api-key"] = account.apiKey;
    return {
      url: `${base}/models`,
      protocol,
      init: { method: "GET", headers },
    };
  }

  if (protocol === "anthropic") {
    const parsed = new URL(rawBase || "https://api.anthropic.com/v1/messages");
    const path = parsed.pathname.replace(/\/+$/, "").replace(/\/messages$/, "");
    parsed.pathname = `${path || "/v1"}/models`;
    if (account.apiKey) headers["x-api-key"] = account.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    headers["anthropic-dangerous-direct-browser-access"] = "true";
    return {
      url: parsed.href,
      protocol,
      init: { method: "GET", headers },
    };
  }

  const parsed = new URL(rawBase);
  const path = parsed.pathname.replace(/\/+$/, "");
  if (/\/(?:chat\/completions|responses|completions)$/.test(path)) {
    parsed.pathname = path.replace(/\/(?:chat\/completions|responses|completions)$/, "/models");
  } else if (/\/models$/.test(path)) {
    parsed.pathname = path;
  } else if (path && path !== "/") {
    parsed.pathname = `${path}/models`;
  } else {
    parsed.pathname = "/v1/models";
  }
  const token = account.oauth?.access || account.apiKey;
  if (token) headers.Authorization = `Bearer ${token}`;
  return {
    url: parsed.href,
    protocol,
    init: { method: "GET", headers },
  };
}

export function parseModelsListResponse(
  protocol: StandaloneProtocol,
  payload: unknown,
): string[] {
  if (!payload || typeof payload !== "object") return [];
  const obj = payload as { data?: unknown[]; models?: unknown[] };
  const ids = new Set<string>();
  const add = (raw: unknown) => {
    if (typeof raw !== "string") return;
    const clean = protocol === "gemini" ? raw.replace(/^models\//, "").trim() : raw.trim();
    if (clean && clean.length <= 140) ids.add(clean);
  };
  if (Array.isArray(obj.data)) {
    for (const item of obj.data) {
      if (typeof item === "string") add(item);
      else if (item && typeof item === "object") add((item as { id?: unknown; name?: unknown }).id ?? (item as { name?: unknown }).name);
    }
  }
  if (Array.isArray(obj.models)) {
    for (const item of obj.models) {
      if (typeof item === "string") add(item);
      else if (item && typeof item === "object") add((item as { id?: unknown; name?: unknown }).name ?? (item as { id?: unknown }).id);
    }
  }
  return Array.from(ids).sort((a, b) => a.localeCompare(b));
}

export async function fetchStandaloneProviderModels(
  account: StandaloneProviderAccount,
  onSaveOAuth?: (next: NonNullable<StandaloneProviderAccount["oauth"]>) => Promise<void>,
): Promise<{ ok: boolean; models: string[]; ms: number; error?: string; fallback?: boolean }> {
  const started = Date.now();
  const preset = getProviderPreset(account.id);
  if (account.oauth && (account.oauth.kind === "chatgpt" || account.oauth.kind === "codex")) {
    return {
      ok: true,
      models: (preset?.models ?? []).map((m) => m.id),
      ms: Date.now() - started,
      fallback: true,
    };
  }
  try {
    const req = buildModelsListRequest(account);
    const res = await fetch(req.url, {
      ...req.init,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 180);
      return {
        ok: false,
        models: [],
        ms: Date.now() - started,
        error: `拉取失败（HTTP ${res.status}）${detail ? `：${detail}` : ""}`,
      };
    }
    const data = await res.json();
    const models = parseModelsListResponse(req.protocol, data);
    if (!models.length) {
      return {
        ok: false,
        models: [],
        ms: Date.now() - started,
        error: "接口未返回可用模型列表，可手动填写模型名。",
      };
    }
    void onSaveOAuth;
    return { ok: true, models, ms: Date.now() - started };
  } catch (err) {
    return {
      ok: false,
      models: [],
      ms: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function testStandaloneProvider(
  account: StandaloneProviderAccount,
  model?: string,
  onSaveOAuth?: (next: NonNullable<StandaloneProviderAccount["oauth"]>) => Promise<void>,
): Promise<{ ok: boolean; ms?: number; sample?: string; error?: string }> {
  try {
    const result = await callStandaloneLlm({
      account,
      model,
      system: "你是连接测试助手。请只回复 OK。",
      messages: [{ role: "user", content: "ping" }],
      signal: AbortSignal.timeout(20_000),
      onSaveOAuth,
    });
    return { ok: true, ms: result.durationMs, sample: result.text.slice(0, 40) || "OK" };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function safeJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function personaInstruction(persona: TranslatePersona | undefined): string {
  if (persona === "tech") return "风格：精准技术文档翻译，保留常用英文专有名词。";
  if (persona === "academic") return "风格：严谨学术论文翻译，术语准确、句式规范。";
  if (persona === "qiaomu") return "风格：自然口语化的向阳乔木科技解读风，通顺好读、不机械直译。";
  return "风格：信达雅的自然中文翻译。";
}

export async function standaloneAiTranslateBatch(opts: {
  account: StandaloneProviderAccount;
  model?: string;
  texts: string[];
  target?: string;
  persona?: TranslatePersona;
  title?: string;
  onSaveOAuth?: (next: NonNullable<StandaloneProviderAccount["oauth"]>) => Promise<void>;
}): Promise<{ ok: boolean; translations: string[]; engine: string; error?: string }> {
  const list = opts.texts.slice(0, 20);
  if (!list.length) return { ok: true, translations: [], engine: "ai" };
  const target = opts.target || "zh-CN";
  const system = `你是专业双语翻译助手。把输入 JSON 数组逐条翻译为 ${target}。${personaInstruction(opts.persona)} 只返回 JSON 对象 {"translations": [...]}，长度与顺序必须与输入完全一致。`;
  const user = JSON.stringify({ title: opts.title || "", texts: list });
  try {
    const res = await callStandaloneLlm({
      account: opts.account,
      model: opts.model,
      system,
      messages: [{ role: "user", content: user }],
      onSaveOAuth: opts.onSaveOAuth,
    });
    const obj = safeJsonObject(res.text);
    const arr = Array.isArray(obj?.translations) ? obj.translations.map((v) => String(v ?? "").trim()) : [];
    if (arr.length === list.length) {
      return { ok: true, translations: arr, engine: `standalone-${opts.account.id}` };
    }
    return {
      ok: false,
      translations: [],
      engine: `standalone-${opts.account.id}`,
      error: "模型返回格式异常，请重试或换用其他模型。",
    };
  } catch (err) {
    return {
      ok: false,
      translations: [],
      engine: `standalone-${opts.account.id}`,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function standaloneAiLookup(opts: {
  account: StandaloneProviderAccount;
  model?: string;
  text: string;
  sentence?: string;
  target?: string;
  onSaveOAuth?: (next: NonNullable<StandaloneProviderAccount["oauth"]>) => Promise<void>;
}): Promise<LookupResponse> {
  const system = `你是双语词典与语境翻译助手。只返回 JSON：{"translation":"","meaning":"","phonetic":"","note":"","example":"","exampleTranslation":""}。目标语言：${opts.target || "zh-CN"}。`;
  const user = opts.sentence
    ? `查询词/短语：${opts.text}\n所在语境：${opts.sentence}`
    : `翻译文本：${opts.text}`;
  const res = await callStandaloneLlm({
    account: opts.account,
    model: opts.model,
    system,
    messages: [{ role: "user", content: user }],
    onSaveOAuth: opts.onSaveOAuth,
  });
  const parsed = safeJsonObject(res.text);
  return {
    ok: true,
    mode: opts.text.trim().split(/\s+/).length <= 3 ? "lookup" : "translate",
    engine: `standalone-${opts.account.id}`,
    engineLabel: `${opts.account.name} · ${res.model}`,
    original: opts.text,
    translation: String(parsed?.translation ?? res.text).trim(),
    meaning: String(parsed?.meaning ?? parsed?.translation ?? res.text).trim(),
    phonetic: String(parsed?.phonetic ?? "").trim(),
    note: String(parsed?.note ?? "").trim() || undefined,
    example: String(parsed?.example ?? "").trim() || undefined,
    exampleTranslation: String(parsed?.exampleTranslation ?? "").trim() || undefined,
  };
}

export async function standaloneAiSummarize(opts: {
  account: StandaloneProviderAccount;
  model?: string;
  title: string;
  url: string;
  text: string;
  onSaveOAuth?: (next: NonNullable<StandaloneProviderAccount["oauth"]>) => Promise<void>;
}): Promise<PageSummaryResponse> {
  const system =
    '你是阅读导读助手。只返回 JSON：{"oneLiner":"一句话核心","takeaways":["要点1","要点2","要点3"],"keyTerms":[{"term":"","note":""}],"readingMinutes":3}';
  const user = `标题：${opts.title}\n地址：${opts.url}\n正文：\n${opts.text.slice(0, 12_000)}`;
  const res = await callStandaloneLlm({
    account: opts.account,
    model: opts.model,
    system,
    messages: [{ role: "user", content: user }],
    onSaveOAuth: opts.onSaveOAuth,
  });
  const obj = safeJsonObject(res.text);
  return {
    ok: true,
    oneLiner: String(obj?.oneLiner ?? res.text.slice(0, 180)).trim(),
    takeaways: Array.isArray(obj?.takeaways) ? obj.takeaways.map((s) => String(s)) : [],
    keyTerms: Array.isArray(obj?.keyTerms)
      ? obj.keyTerms
          .filter((x): x is { term?: string; note?: string } => Boolean(x && typeof x === "object"))
          .map((x) => ({ term: String(x.term ?? ""), note: String(x.note ?? "") }))
      : [],
    readingMinutes: Number(obj?.readingMinutes) || Math.max(1, Math.round(opts.text.length / 800)),
    engineLabel: `${opts.account.name} · ${res.model}`,
  };
}

export async function standaloneAiAsk(opts: {
  account: StandaloneProviderAccount;
  model?: string;
  title: string;
  url: string;
  text: string;
  question: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  personaPrompt?: string;
  globalPrompt?: string;
  extraContexts?: Array<{ label: string; quote: string }>;
  images?: Array<{ label: string; dataUrl: string }>;
  signal?: AbortSignal;
  onMeta?: (meta: { engineLabel: string; isCli: boolean }) => void;
  onDelta?: (delta: string) => void;
  onThink?: (delta: string) => void;
  onSaveOAuth?: (next: NonNullable<StandaloneProviderAccount["oauth"]>) => Promise<void>;
}): Promise<PageAskResponse> {
  const sysParts = [
    opts.personaPrompt?.trim() || "你是细致、诚实、直击重点的网页阅读伴读助手。优先基于当前网页内容回答，不要编造。",
    opts.globalPrompt?.trim() || "",
    `当前网页标题：${opts.title}\n地址：${opts.url}`,
    opts.extraContexts?.length
      ? `补充引用：\n${opts.extraContexts.map((c) => `- ${c.label}：${c.quote}`).join("\n")}`
      : "",
    opts.text.trim() ? `网页正文摘录：\n${opts.text.slice(0, 12_000)}` : "",
  ].filter(Boolean);
  const turns: ChatTurn[] = [
    ...(opts.history ?? []).slice(-10).map((h) => ({ role: h.role, content: h.content })),
    { role: "user", content: opts.question, images: opts.images },
  ];
  const res = await callStandaloneLlm({
    account: opts.account,
    model: opts.model,
    system: sysParts.join("\n\n"),
    messages: turns,
    signal: opts.signal,
    onMeta: opts.onMeta,
    onDelta: opts.onDelta,
    onThink: opts.onThink,
    onSaveOAuth: opts.onSaveOAuth,
  });
  return {
    ok: true,
    answer: res.text,
    engineLabel: `${opts.account.name} · ${res.model}`,
    providerId: opts.account.id,
    model: res.model,
    isCli: false,
    durationMs: res.durationMs,
  };
}

export async function standaloneAiAnalyzeSentence(opts: {
  account: StandaloneProviderAccount;
  model?: string;
  sentence: string;
  context?: string;
  onSaveOAuth?: (next: NonNullable<StandaloneProviderAccount["oauth"]>) => Promise<void>;
}): Promise<SentenceAnalysisResponse> {
  const system =
    '你是英语长难句拆解专家。只返回 JSON：{"translation":"","trunk":"","trunkZh":"","chunks":[{"text":"","role":"","isTrunk":true,"note":""}],"obstacles":[{"span":"","kind":"","explanation":""}],"summary":""}';
  const user = `原句：${opts.sentence}${opts.context ? `\n上下文：${opts.context}` : ""}`;
  const res = await callStandaloneLlm({
    account: opts.account,
    model: opts.model,
    system,
    messages: [{ role: "user", content: user }],
    onSaveOAuth: opts.onSaveOAuth,
  });
  const obj = safeJsonObject(res.text);
  if (!obj) return { ok: false, error: "长难句拆解返回格式异常，请重试。" };
  return {
    ok: true,
    analysis: {
      sentence: opts.sentence,
      translation: String(obj.translation ?? ""),
      trunk: String(obj.trunk ?? ""),
      trunkZh: String(obj.trunkZh ?? ""),
      chunks: Array.isArray(obj.chunks) ? (obj.chunks as NonNullable<SentenceAnalysisResponse["analysis"]>["chunks"]) : [],
      obstacles: Array.isArray(obj.obstacles) ? (obj.obstacles as NonNullable<SentenceAnalysisResponse["analysis"]>["obstacles"]) : [],
      summary: String(obj.summary ?? ""),
      engineLabel: `${opts.account.name} · ${res.model}`,
    },
  };
}

export async function standaloneAiExplainImage(opts: {
  account: StandaloneProviderAccount;
  model?: string;
  imageDataUrl: string;
  pageTitle?: string;
  prompt?: string;
  onSaveOAuth?: (next: NonNullable<StandaloneProviderAccount["oauth"]>) => Promise<void>;
}): Promise<VisionExplainResponse> {
  const system =
    '你是图表与网页图片解读助手。只返回 JSON：{"summary":"","translatedText":"","keyPoints":[""]}';
  const res = await callStandaloneLlm({
    account: opts.account,
    model: opts.model,
    system,
    messages: [
      {
        role: "user",
        content: opts.prompt || `请解读这张图片${opts.pageTitle ? `（来自《${opts.pageTitle}》）` : ""}，提取并翻译关键文字。`,
        images: [{ label: "[图 1]", dataUrl: opts.imageDataUrl }],
      },
    ],
    onSaveOAuth: opts.onSaveOAuth,
  });
  const obj = safeJsonObject(res.text);
  return {
    ok: true,
    summary: String(obj?.summary ?? res.text).trim(),
    translatedText: String(obj?.translatedText ?? "").trim(),
    keyPoints: Array.isArray(obj?.keyPoints) ? obj.keyPoints.map((x) => String(x)) : [],
    engineLabel: `${opts.account.name} · ${res.model}`,
  };
}

export async function standaloneAiWordTips(opts: {
  account: StandaloneProviderAccount;
  word: string;
  sentence?: string;
  onSaveOAuth?: (next: NonNullable<StandaloneProviderAccount["oauth"]>) => Promise<void>;
}): Promise<WordMemoryTipsResponse> {
  const system =
    '你是英语词汇记忆助手。只返回 JSON：{"cefr":"","contextMeaning":"","tips":[{"kind":"词根/联结/语境","content":""}]}';
  const res = await callStandaloneLlm({
    account: opts.account,
    system,
    messages: [{ role: "user", content: `单词：${opts.word}\n语境：${opts.sentence || ""}` }],
    onSaveOAuth: opts.onSaveOAuth,
  });
  const obj = safeJsonObject(res.text);
  return {
    ok: true,
    word: opts.word,
    cefr: String(obj?.cefr ?? ""),
    contextMeaning: String(obj?.contextMeaning ?? ""),
    tips: Array.isArray(obj?.tips) ? (obj.tips as WordMemoryTipsResponse["tips"]) : [],
    engineLabel: `${opts.account.name} · ${res.model}`,
  };
}
