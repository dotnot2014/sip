/**
 * [INPUT]: 浏览器 local 存储与用户配置的独立模型/账号偏好。
 * [OUTPUT]: 未开放 OAuth 时，兼容的服务改用密钥入口。定义主流优先的独立厂商目录（OAuth 第一、主流 API 第二、本机模型沉底折叠）、类型定义与配置读写清洗。
 * [POS]: 独立运行核心层配置源。API Key 与 OAuth 令牌只保存在 storage.local，绝不发送到网页或第三方。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export type StandaloneMode = "sip" | "oauth" | "api" | "local-llm" | "browser-only";
export type AuthKind = "chatgpt" | "codex" | "openrouter" | "tokendance";
export type StandaloneProtocol = "openai" | "responses" | "anthropic" | "gemini" | "ollama";
export type ProviderTier = "oauth" | "api" | "local";

export interface OAuthCredentials {
  kind: "chatgpt" | "codex";
  clientId: string;
  access: string;
  refresh: string;
  idToken?: string;
  expires: number;
  accountId?: string;
  email?: string;
  plan?: string;
}

export interface StandaloneModelOption {
  id: string;
  name: string;
}

export interface StandaloneProviderPreset {
  id: string;
  name: string;
  tier: ProviderTier;
  protocol: StandaloneProtocol;
  baseUrl: string;
  keyRequired: boolean;
  keyHelpUrl?: string;
  oauthKind?: AuthKind;
  note: string;
  defaultModel: string;
  models: StandaloneModelOption[];
}

export interface StandaloneProviderAccount {
  id: string;
  name: string;
  protocol: StandaloneProtocol;
  baseUrl: string;
  model: string;
  apiKey: string;
  oauth?: OAuthCredentials;
  fetchedModels?: string[];
  enabled: boolean;
}

export interface StandaloneConfig {
  activeProviderId: string;
  activeModel: string;
  accounts: Record<string, StandaloneProviderAccount>;
}

/**
 * 按主流程度排序：
 * 1. Tier 1（oauth）：ChatGPT / Codex / OpenRouter / TokenDance 一键授权（仅 Chrome）
 * 2. Tier 2（api）：DeepSeek / Gemini / OpenAI / Anthropic / Moonshot / 硅基流动 / Magpie / 自定义
 * 3. Tier 4（local）：Ollama / LM Studio（折叠在高级设置里，默认不推）
 */
export const STANDALONE_PROVIDER_PRESETS: StandaloneProviderPreset[] = [
  // ---- Tier 1: OAuth 一键登录（仅 Chrome）----
  {
    id: "chatgpt",
    name: "ChatGPT 授权登录",
    tier: "oauth",
    protocol: "responses",
    baseUrl: "https://api.openai.com/v1",
    keyRequired: false,
    oauthKind: "chatgpt",
    note: "复用 ChatGPT 订阅额度（仅 Chrome）；若官方调整授权接口，可随时切换 API Key",
    defaultModel: "gpt-5.6-luna",
    models: [
      { id: "gpt-5.6-luna", name: "GPT-5.6 Luna" },
      { id: "gpt-5.6-terra", name: "GPT-5.6 Terra" },
      { id: "gpt-5.6-sol", name: "GPT-5.6 Sol" },
    ],
  },
  {
    id: "codex",
    name: "Codex 授权登录",
    tier: "oauth",
    protocol: "responses",
    baseUrl: "https://chatgpt.com/backend-api/codex",
    keyRequired: false,
    oauthKind: "codex",
    note: "复用 Codex 订阅额度（仅 Chrome）；若 1455 端口被本机 CLI 占用，可先关闭再登录",
    defaultModel: "gpt-5.6-sol",
    models: [
      { id: "gpt-5.6-sol", name: "GPT-5.6 Sol" },
      { id: "gpt-5.6-luna", name: "GPT-5.6 Luna" },
    ],
  },
  {
    id: "openrouter",
    name: "OpenRouter 一键授权",
    tier: "oauth",
    protocol: "openai",
    baseUrl: "https://openrouter.ai/api/v1/chat/completions",
    keyRequired: false,
    oauthKind: "openrouter",
    note: "授权后自动领取 OpenRouter API Key，可调用多家模型",
    defaultModel: "openai/gpt-4o-mini",
    models: [
      { id: "openai/gpt-4o-mini", name: "GPT-4o mini" },
      { id: "anthropic/claude-haiku-4.5", name: "Claude Haiku 4.5" },
      { id: "google/gemini-2.5-flash", name: "Gemini 2.5 Flash" },
    ],
  },
  {
    id: "tokendance",
    name: "词元跳动 TokenDance",
    tier: "oauth",
    protocol: "openai",
    baseUrl: "https://tokendance.space/gateway/v1/chat/completions",
    keyRequired: false,
    oauthKind: "tokendance",
    note: "授权后自动领取 API Key，国内直连稳定",
    defaultModel: "deepseek-v4-flash",
    models: [
      { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" },
      { id: "qwen3.8-flash", name: "Qwen 3.8 Flash" },
      { id: "kimi-k3", name: "Kimi K3" },
    ],
  },

  // ---- Tier 2: 主流 API Key ----
  {
    id: "deepseek",
    name: "DeepSeek",
    tier: "api",
    protocol: "openai",
    baseUrl: "https://api.deepseek.com/v1/chat/completions",
    keyRequired: true,
    keyHelpUrl: "https://platform.deepseek.com/api_keys",
    note: "高性价比中文翻译与伴读首选，默认关闭冗余思考提升响应速度",
    defaultModel: "deepseek-flash",
    models: [
      { id: "deepseek-flash", name: "DeepSeek V4.1 Flash" },
      { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" },
    ],
  },
  {
    id: "google-gemini",
    name: "Google Gemini API",
    tier: "api",
    protocol: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    keyRequired: true,
    keyHelpUrl: "https://aistudio.google.com/apikey",
    note: "个人 Gemini 订阅（AGY CLI）需安装 Sip 桌面端；无 Sip 时使用此 API Key",
    defaultModel: "gemini-3.1-flash-lite",
    models: [
      { id: "gemini-3.1-flash-lite", name: "Gemini 3.1 Flash Lite" },
      { id: "gemini-3.5-flash", name: "Gemini 3.5 Flash" },
      { id: "gemini-3.1-pro-preview", name: "Gemini 3.1 Pro Preview" },
    ],
  },
  {
    id: "openai",
    name: "OpenAI API",
    tier: "api",
    protocol: "openai",
    baseUrl: "https://api.openai.com/v1/chat/completions",
    keyRequired: true,
    keyHelpUrl: "https://platform.openai.com/api-keys",
    note: "标准 OpenAI API Key",
    defaultModel: "gpt-5.6-luna",
    models: [
      { id: "gpt-5.6-luna", name: "GPT-5.6 Luna" },
      { id: "gpt-5.6-terra", name: "GPT-5.6 Terra" },
      { id: "gpt-5.6-sol", name: "GPT-5.6 Sol" },
    ],
  },
  {
    id: "anthropic",
    name: "Anthropic Claude",
    tier: "api",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com/v1/messages",
    keyRequired: true,
    keyHelpUrl: "https://console.anthropic.com/settings/keys",
    note: "直连 Anthropic Messages API",
    defaultModel: "claude-haiku-4-5",
    models: [
      { id: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
      { id: "claude-sonnet-5", name: "Claude Sonnet 5" },
      { id: "claude-opus-5", name: "Claude Opus 5" },
    ],
  },
  {
    id: "moonshot",
    name: "Moonshot Kimi",
    tier: "api",
    protocol: "openai",
    baseUrl: "https://api.moonshot.ai/v1/chat/completions",
    keyRequired: true,
    keyHelpUrl: "https://platform.kimi.ai/console/api-keys",
    note: "长文伴读与中文理解稳定",
    defaultModel: "kimi-k3",
    models: [
      { id: "kimi-k3", name: "Kimi K3" },
      { id: "kimi-k2.6", name: "Kimi K2.6" },
    ],
  },
  {
    id: "siliconflow",
    name: "硅基流动 SiliconFlow",
    tier: "api",
    protocol: "openai",
    baseUrl: "https://api.siliconflow.cn/v1/chat/completions",
    keyRequired: true,
    keyHelpUrl: "https://cloud.siliconflow.cn/account/ak",
    note: "国内直连，可与云端语音转写共用同一个 Key",
    defaultModel: "Qwen/Qwen3-32B",
    models: [
      { id: "Qwen/Qwen3-32B", name: "Qwen3 32B" },
      { id: "deepseek-ai/DeepSeek-V3", name: "DeepSeek V3" },
    ],
  },
  {
    id: "magpie",
    name: "Magpie",
    tier: "api",
    protocol: "openai",
    baseUrl: "https://magpie.qiaomu.ai/v1/chat/completions",
    keyRequired: true,
    note: "乔木自建 OpenAI 兼容网关",
    defaultModel: "deepseek-v4-flash",
    models: [
      { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" },
      { id: "gpt-5.6-luna", name: "GPT-5.6 Luna" },
    ],
  },
  {
    id: "custom",
    name: "自定义 OpenAI 兼容",
    tier: "api",
    protocol: "openai",
    baseUrl: "",
    keyRequired: false,
    note: "填写任意兼容 /chat/completions 的端点与模型名",
    defaultModel: "",
    models: [],
  },

  // ---- Tier 4: 高级折叠备选（仅本机极客按需启用）----
  {
    id: "ollama",
    name: "Ollama（本机离线）",
    tier: "local",
    protocol: "ollama",
    baseUrl: "http://127.0.0.1:11434/api/chat",
    keyRequired: false,
    note: "数据不出本机；若遇 403，请设置环境变量 OLLAMA_ORIGINS=chrome-extension://* 后重启 Ollama",
    defaultModel: "qwen3.5",
    models: [
      { id: "qwen3.5", name: "Qwen 3.5" },
      { id: "gemma4", name: "Gemma 4" },
      { id: "llama3.3", name: "Llama 3.3" },
    ],
  },
  {
    id: "lmstudio",
    name: "LM Studio（本机离线）",
    tier: "local",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:1234/v1/chat/completions",
    keyRequired: false,
    note: "默认端口 1234，需在 LM Studio 中开启 Local Server",
    defaultModel: "local-model",
    models: [{ id: "local-model", name: "当前已加载模型" }],
  },
];

export const STANDALONE_CONFIG_KEY = "sip_ext_standalone_config_v1";

// -- 只切换目录入口。已有模型、账号编号和请求协议保持不变。 --
export function availableProviderPresets(oauth: boolean): StandaloneProviderPreset[] {
  if (oauth) return STANDALONE_PROVIDER_PRESETS;
  return STANDALONE_PROVIDER_PRESETS.flatMap((preset): StandaloneProviderPreset[] => {
    if (preset.tier !== "oauth") return [preset];
    if (preset.id !== "openrouter" && preset.id !== "tokendance") return [];
    return [{
      ...preset, tier: "api", keyRequired: true, oauthKind: undefined,
      name: preset.id === "openrouter" ? "OpenRouter" : preset.name,
      note: "输入该服务的 API Key。密钥保存在当前浏览器中。",
    }];
  });
}

export function getProviderPreset(id: string): StandaloneProviderPreset | undefined {
  return STANDALONE_PROVIDER_PRESETS.find((p) => p.id === id);
}

export function defaultStandaloneConfig(): StandaloneConfig {
  return {
    activeProviderId: "",
    activeModel: "",
    accounts: {},
  };
}

function cleanOAuth(raw: unknown): OAuthCredentials | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Partial<OAuthCredentials>;
  if ((o.kind !== "chatgpt" && o.kind !== "codex") || typeof o.access !== "string" || !o.access) {
    return undefined;
  }
  return {
    kind: o.kind,
    clientId: typeof o.clientId === "string" ? o.clientId : "",
    access: o.access,
    refresh: typeof o.refresh === "string" ? o.refresh : "",
    idToken: typeof o.idToken === "string" ? o.idToken : undefined,
    expires: Number.isFinite(Number(o.expires)) ? Number(o.expires) : 0,
    accountId: typeof o.accountId === "string" ? o.accountId : undefined,
    email: typeof o.email === "string" ? o.email : undefined,
    plan: typeof o.plan === "string" ? o.plan : undefined,
  };
}

export function sanitizeStandaloneConfig(raw: unknown): StandaloneConfig {
  const base = defaultStandaloneConfig();
  if (!raw || typeof raw !== "object") return base;
  const obj = raw as Partial<StandaloneConfig>;
  const accounts: Record<string, StandaloneProviderAccount> = {};
  if (obj.accounts && typeof obj.accounts === "object") {
    for (const [id, entry] of Object.entries(obj.accounts)) {
      if (!entry || typeof entry !== "object") continue;
      const preset = getProviderPreset(id);
      const a = entry as Partial<StandaloneProviderAccount>;
      const protocol: StandaloneProtocol =
        a.protocol === "openai" ||
        a.protocol === "responses" ||
        a.protocol === "anthropic" ||
        a.protocol === "gemini" ||
        a.protocol === "ollama"
          ? a.protocol
          : (preset?.protocol ?? "openai");
      accounts[id] = {
        id,
        name: typeof a.name === "string" && a.name.trim() ? a.name.trim().slice(0, 60) : (preset?.name ?? id),
        protocol,
        baseUrl: typeof a.baseUrl === "string" && a.baseUrl.trim() ? a.baseUrl.trim().slice(0, 400) : (preset?.baseUrl ?? ""),
        model: typeof a.model === "string" ? a.model.trim().slice(0, 140) : (preset?.defaultModel ?? ""),
        apiKey: typeof a.apiKey === "string" ? a.apiKey.trim().slice(0, 500) : "",
        oauth: cleanOAuth(a.oauth),
        fetchedModels: Array.isArray(a.fetchedModels)
          ? Array.from(new Set(a.fetchedModels.filter((m): m is string => typeof m === "string" && Boolean(m.trim())).map((m) => m.trim().slice(0, 140)))).slice(0, 200)
          : undefined,
        enabled: a.enabled !== false,
      };
    }
  }
  const activeProviderId =
    typeof obj.activeProviderId === "string" && accounts[obj.activeProviderId]
      ? obj.activeProviderId
      : "";
  const activeModel =
    typeof obj.activeModel === "string"
      ? obj.activeModel.trim().slice(0, 140)
      : (activeProviderId ? accounts[activeProviderId]?.model ?? "" : "");
  return { activeProviderId, activeModel, accounts };
}

export function isAccountUsable(account: StandaloneProviderAccount | undefined): boolean {
  if (!account || !account.enabled) return false;
  const preset = getProviderPreset(account.id);
  if (account.oauth && account.oauth.access) return true;
  if (preset?.tier === "local") return Boolean(account.baseUrl.trim());
  if (preset?.oauthKind === "chatgpt" || preset?.oauthKind === "codex") return Boolean(account.oauth?.access);
  if (preset?.keyRequired) return Boolean(account.apiKey.trim());
  return Boolean(account.baseUrl.trim() && (account.apiKey.trim() || account.id === "custom"));
}

export function pickActiveAccount(config: StandaloneConfig): StandaloneProviderAccount | undefined {
  if (config.activeProviderId && isAccountUsable(config.accounts[config.activeProviderId])) {
    return config.accounts[config.activeProviderId];
  }
  // 严格按主流优先级回退：OAuth > 主流 API > 本机模型
  const order = STANDALONE_PROVIDER_PRESETS.map((p) => p.id);
  for (const id of order) {
    const acc = config.accounts[id];
    if (isAccountUsable(acc)) return acc;
  }
  for (const acc of Object.values(config.accounts)) {
    if (isAccountUsable(acc)) return acc;
  }
  return undefined;
}

export function modeOfAccount(account: StandaloneProviderAccount | undefined): StandaloneMode {
  if (!account) return "browser-only";
  const preset = getProviderPreset(account.id);
  if (account.oauth || preset?.oauthKind === "chatgpt" || preset?.oauthKind === "codex") {
    return "oauth";
  }
  if (preset?.tier === "local") return "local-llm";
  return "api";
}

/** 对外返回给 UI 的脱敏视图，不回传明文 token/key。 */
export function redactStandaloneConfig(config: StandaloneConfig): {
  activeProviderId: string;
  activeModel: string;
  accounts: Record<
    string,
    {
      id: string;
      name: string;
      protocol: StandaloneProtocol;
      baseUrl: string;
      model: string;
      hasApiKey: boolean;
      apiKeyMask: string;
      hasOAuth: boolean;
      oauthEmail?: string;
      oauthPlan?: string;
      oauthExpires?: number;
      fetchedModels?: string[];
      usable: boolean;
      enabled: boolean;
    }
  >;
} {
  const accounts: ReturnType<typeof redactStandaloneConfig>["accounts"] = {};
  for (const [id, acc] of Object.entries(config.accounts)) {
    const mask =
      acc.apiKey.length >= 10
        ? `${acc.apiKey.slice(0, 4)}…${acc.apiKey.slice(-4)}`
        : acc.apiKey
          ? "已配置"
          : "";
    accounts[id] = {
      id: acc.id,
      name: acc.name,
      protocol: acc.protocol,
      baseUrl: acc.baseUrl,
      model: acc.model,
      hasApiKey: Boolean(acc.apiKey),
      apiKeyMask: mask,
      hasOAuth: Boolean(acc.oauth?.access),
      oauthEmail: acc.oauth?.email,
      oauthPlan: acc.oauth?.plan,
      oauthExpires: acc.oauth?.expires,
      fetchedModels: acc.fetchedModels,
      usable: isAccountUsable(acc),
      enabled: acc.enabled,
    };
  }
  return {
    activeProviderId: config.activeProviderId,
    activeModel: config.activeModel,
    accounts,
  };
}

type StorageArea = {
  get: (key: string) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
};

let memoryConfig = defaultStandaloneConfig();

function getStorageArea(): StorageArea | null {
  const g = globalThis as {
    browser?: { storage?: { local?: StorageArea } };
    chrome?: { storage?: { local?: StorageArea } };
  };
  return g.browser?.storage?.local ?? g.chrome?.storage?.local ?? null;
}

export async function loadStandaloneConfig(): Promise<StandaloneConfig> {
  const area = getStorageArea();
  if (!area) return sanitizeStandaloneConfig(memoryConfig);
  try {
    const raw = await area.get(STANDALONE_CONFIG_KEY);
    return sanitizeStandaloneConfig(raw?.[STANDALONE_CONFIG_KEY]);
  } catch {
    return defaultStandaloneConfig();
  }
}

let configWrite = Promise.resolve();

export function saveStandaloneConfig(next: StandaloneConfig): Promise<StandaloneConfig> {
  const clean = sanitizeStandaloneConfig(next);
  const run = configWrite.then(async () => {
    memoryConfig = clean;
    const area = getStorageArea();
    if (area) {
      await area.set({ [STANDALONE_CONFIG_KEY]: clean });
    }
    return clean;
  });
  configWrite = run.then(() => {}, () => {});
  return run;
}

export async function upsertStandaloneAccount(
  id: string,
  patch: Partial<StandaloneProviderAccount>,
  makeActive = false,
): Promise<StandaloneConfig> {
  const cfg = await loadStandaloneConfig();
  const preset = getProviderPreset(id);
  const prev = cfg.accounts[id];
  const nextAcc: StandaloneProviderAccount = {
    id,
    name: patch.name ?? prev?.name ?? preset?.name ?? id,
    protocol: patch.protocol ?? prev?.protocol ?? preset?.protocol ?? "openai",
    baseUrl: patch.baseUrl ?? prev?.baseUrl ?? preset?.baseUrl ?? "",
    model: patch.model ?? prev?.model ?? preset?.defaultModel ?? "",
    apiKey: patch.apiKey !== undefined ? patch.apiKey.trim() : (prev?.apiKey ?? ""),
    oauth: "oauth" in patch ? patch.oauth : prev?.oauth,
    fetchedModels: patch.fetchedModels !== undefined ? patch.fetchedModels : prev?.fetchedModels,
    enabled: patch.enabled ?? prev?.enabled ?? true,
  };
  const accounts = { ...cfg.accounts, [id]: nextAcc };
  const activeProviderId = makeActive || !cfg.activeProviderId ? id : cfg.activeProviderId;
  const activeModel =
    makeActive || activeProviderId === id ? nextAcc.model || preset?.defaultModel || "" : cfg.activeModel;
  return await saveStandaloneConfig({ activeProviderId, activeModel, accounts });
}
