/**
 * [INPUT]: 用户发起的 OAuth 登录（ChatGPT SIWC / Codex / OpenRouter / TokenDance）与浏览器 tabs API。
 * [OUTPUT]: 纯浏览器零服务器 PKCE OAuth 适配层：tabs.onUpdated 拦截 1455 回调、120s 超时、手动粘贴回调 URL 兜底、单飞 token 刷新与 Responses API 构造。
 * [POS]: 吸收自乔木剪藏 oauth/core.ts & accounts.ts；Safari MV2 自动禁用 OAuth，失败时统一提示可降级至 API Key。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { AuthKind, OAuthCredentials } from "./providers.ts";

const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const CODEX_AUTHORIZE = "https://auth.openai.com/oauth/authorize";
const CODEX_TOKEN = "https://auth.openai.com/oauth/token";
const CODEX_REDIRECT = "http://localhost:1455/auth/callback";
const CODEX_SCOPES = "openid profile email offline_access api.connectors.read api.connectors.invoke";
export const CODEX_BASE = "https://chatgpt.com/backend-api/codex";
const CODEX_VERSION = "0.159.0";

const SIWC_AUTHORIZE = "https://auth.openai.com/api/accounts/authorize";
const SIWC_TOKEN = "https://auth.openai.com/api/accounts/oauth/token";
const SIWC_ISSUER = "https://auth.openai.com";
const SIWC_RESOURCE = "https://api.openai.com/v1";
const SIWC_DIRECT_SCOPE = "chatgpt.tokens.use.direct";
const SIWC_SCOPES = `openid profile email offline_access resource.invoke ${SIWC_DIRECT_SCOPE}`;
export const CHATGPT_BASE = "https://api.openai.com/v1";
const SIWC_REDIRECT = "http://127.0.0.1:1455/auth/callback";

const OPENROUTER_AUTH = "https://openrouter.ai/auth";
const OPENROUTER_EXCHANGE = "https://openrouter.ai/api/v1/auth/keys";
const TOKENDANCE_AUTH = "https://tokendance.space/auth";
const TOKENDANCE_EXCHANGE = "https://tokendance.space/portal/api/v1/auth/keys";
const APP_URL = "https://github.com/joeseesun/sip";

const REFRESH_MARGIN_MS = 3 * 60 * 1000;
export const OAUTH_TIMEOUT_MS = 120_000;

export interface OAuthSignInResult {
  ok: boolean;
  kind: AuthKind;
  apiKey?: string;
  oauth?: OAuthCredentials;
  label?: string;
  error?: string;
  fallbackToApiKey?: boolean;
  manualRequired?: boolean;
}

export interface ChatTurnImage {
  label: string;
  dataUrl: string;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
  images?: ChatTurnImage[];
}

export interface SignInHandle {
  kind: AuthKind;
  redirectPrefix: string;
  authorizeUrl: string;
  result: Promise<URL>;
  submitUrl: (raw: string) => boolean;
  cancel: () => void;
}

export interface OAuthTabsAdapter {
  createTab: (url: string) => Promise<{ id?: number }>;
  removeTab: (tabId: number) => Promise<void>;
  onUpdated: {
    addListener: (cb: (tabId: number, info: { url?: string }, tab?: { url?: string }) => void) => void;
    removeListener: (cb: (tabId: number, info: { url?: string }, tab?: { url?: string }) => void) => void;
  };
  onRemoved: {
    addListener: (cb: (tabId: number) => void) => void;
    removeListener: (cb: (tabId: number) => void) => void;
  };
}

export function isOAuthSupportedBrowser(userAgent?: string): boolean {
  const ua = userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  // Safari MV2 的 tabs.onUpdated 与跨域 127.0.0.1 回调拦截不可靠，只放 API Key + Sip 桥接。
  const isSafari = /Safari/i.test(ua) && !/(Chrome|Chromium|Edg|OPR|Brave|Firefox)/i.test(ua);
  return !isSafari;
}

export function randomString(length: number): string {
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~";
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomString(64);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64UrlEncode(new Uint8Array(digest)) };
}

export function jwtClaims(token: string | undefined): Record<string, unknown> {
  try {
    const part = (token || "").split(".")[1];
    if (!part) return {};
    const padded = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    const bin = atob(padded);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function formatOAuthError(kind: AuthKind, raw: unknown): OAuthSignInResult {
  const msg = raw instanceof Error ? raw.message : String(raw ?? "授权失败");
  const isPortConflict = /1455|EADDRINUSE|occupied|address already in use|抢占|占用/i.test(msg);
  const finalMsg = isPortConflict
    ? "1455 回调端口可能被本机 Codex CLI 占用，请先关闭再试，或改用 API Key / 手动粘贴回调地址。"
    : msg;
  return {
    ok: false,
    kind,
    error: finalMsg,
    fallbackToApiKey: true,
    manualRequired: /超时|拦截|关闭/.test(finalMsg),
  };
}

function getBrowserTabsAdapter(): OAuthTabsAdapter | null {
  const g = globalThis as {
    browser?: {
      tabs?: {
        create: (opts: { url: string }) => Promise<{ id?: number }>;
        remove: (id: number) => Promise<void>;
        onUpdated: OAuthTabsAdapter["onUpdated"];
        onRemoved: OAuthTabsAdapter["onRemoved"];
      };
    };
    chrome?: {
      tabs?: {
        create: (opts: { url: string }) => Promise<{ id?: number }>;
        remove: (id: number) => Promise<void>;
        onUpdated: OAuthTabsAdapter["onUpdated"];
        onRemoved: OAuthTabsAdapter["onRemoved"];
      };
    };
  };
  const tabs = g.browser?.tabs ?? g.chrome?.tabs;
  if (!tabs?.create || !tabs?.onUpdated || !tabs?.onRemoved) return null;
  return {
    createTab: (url) => tabs.create({ url }),
    removeTab: (id) => tabs.remove(id).catch(() => {}),
    onUpdated: tabs.onUpdated,
    onRemoved: tabs.onRemoved,
  };
}

export function isMatchingCallbackUrl(rawUrl: string, redirectPrefix: string): boolean {
  try {
    const candidate = new URL(rawUrl.trim());
    const expected = new URL(redirectPrefix);
    if (candidate.protocol !== expected.protocol) return false;
    if (candidate.pathname !== expected.pathname) return false;
    // 兼容 localhost 与 127.0.0.1 互转
    const normHost = (h: string) => (h === "127.0.0.1" || h === "localhost" ? "loopback" : h);
    return normHost(candidate.hostname) === normHost(expected.hostname) && candidate.port === expected.port;
  } catch {
    return false;
  }
}

export function openSignInFlow(
  kind: AuthKind,
  authorizeUrl: string,
  redirectPrefix: string,
  tabsAdapter?: OAuthTabsAdapter | null,
  timeoutMs = OAUTH_TIMEOUT_MS,
): SignInHandle {
  const tabs = tabsAdapter ?? getBrowserTabsAdapter();
  let tabId: number | undefined;
  let finished = false;
  let resolve!: (url: URL) => void;
  let reject!: (err: Error) => void;
  const result = new Promise<URL>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  const timer = setTimeout(() => {
    end(new Error("授权超时，请重试；如果浏览器停留在回调页，也可复制地址栏 URL 手动完成授权。"));
  }, timeoutMs);

  const onUpdated = (id: number, info: { url?: string }, tab?: { url?: string }) => {
    if (tabId !== undefined && id !== tabId) return;
    const url = info.url || tab?.url || "";
    if (url && isMatchingCallbackUrl(url, redirectPrefix)) {
      end(undefined, new URL(url));
    }
  };
  const onRemoved = (id: number) => {
    if (tabId !== undefined && id === tabId) {
      end(new Error("授权窗口已关闭，如需继续可重新点击登录或改用 API Key。"));
    }
  };

  function end(err?: Error, url?: URL): void {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (tabs) {
      tabs.onUpdated.removeListener(onUpdated);
      tabs.onRemoved.removeListener(onRemoved);
      if (tabId !== undefined) void tabs.removeTab(tabId);
    }
    if (url) resolve(url);
    else reject(err ?? new Error("授权已取消"));
  }

  if (tabs) {
    tabs.onUpdated.addListener(onUpdated);
    tabs.onRemoved.addListener(onRemoved);
    tabs
      .createTab(authorizeUrl)
      .then((tab) => {
        tabId = tab.id;
      })
      .catch((err) => {
        end(err instanceof Error ? err : new Error(String(err)));
      });
  }

  return {
    kind,
    redirectPrefix,
    authorizeUrl,
    result,
    submitUrl(raw: string): boolean {
      if (!isMatchingCallbackUrl(raw, redirectPrefix)) return false;
      end(undefined, new URL(raw.trim()));
      return true;
    },
    cancel: () => end(new Error("授权已取消")),
  };
}

let hostIdCache = "";
function getHostId(): string {
  if (hostIdCache) return hostIdCache;
  hostIdCache = `urn:uuid:${crypto.randomUUID()}`;
  return hostIdCache;
}

async function postToken(
  url: string,
  body: string | Record<string, string>,
  label: string,
): Promise<Record<string, unknown>> {
  const isJson = typeof body !== "string";
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": isJson ? "application/json" : "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: isJson ? JSON.stringify(body) : body,
    credentials: "omit",
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // 保留原文错误
  }
  if (!res.ok) {
    const errObj = data.error as { message?: string } | string | undefined;
    const reason =
      (typeof data.error_description === "string" ? data.error_description : "") ||
      (typeof errObj === "object" && errObj?.message ? errObj.message : "") ||
      (typeof errObj === "string" ? errObj : "") ||
      text.slice(0, 160);
    const err = new Error(`${label}失败（HTTP ${res.status}）${reason ? `：${reason}` : ""}`) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }
  return data;
}

function buildCredentials(
  kind: "chatgpt" | "codex",
  tok: Record<string, unknown>,
  base: Partial<OAuthCredentials>,
): OAuthCredentials {
  const id = jwtClaims(typeof tok.id_token === "string" ? tok.id_token : undefined);
  const accessClaims = jwtClaims(typeof tok.access_token === "string" ? tok.access_token : undefined);
  const auth = (id["https://api.openai.com/auth"] as Record<string, unknown> | undefined) ?? {};
  const accessAuth = (accessClaims["https://api.openai.com/auth"] as Record<string, unknown> | undefined) ?? {};
  const nowSec = Date.now() / 1000;
  const expClaim = typeof accessClaims.exp === "number" ? accessClaims.exp - nowSec : 3600;
  const lifetime = Number(tok.expires_in) || expClaim || 3600;
  return {
    kind,
    clientId: base.clientId || "",
    access: String(tok.access_token || ""),
    refresh: typeof tok.refresh_token === "string" && tok.refresh_token ? tok.refresh_token : (base.refresh || ""),
    idToken: typeof tok.id_token === "string" ? tok.id_token : base.idToken,
    expires: Date.now() + lifetime * 1000,
    accountId:
      (typeof auth.chatgpt_account_id === "string" ? auth.chatgpt_account_id : undefined) ||
      (typeof accessAuth.chatgpt_account_id === "string" ? accessAuth.chatgpt_account_id : undefined) ||
      base.accountId,
    email: (typeof id.email === "string" ? id.email : undefined) || base.email,
    plan:
      (typeof auth.chatgpt_plan_type === "string" ? auth.chatgpt_plan_type : undefined) ||
      (typeof accessAuth.chatgpt_plan_type === "string" ? accessAuth.chatgpt_plan_type : undefined) ||
      base.plan,
  };
}

export interface PendingOAuthSession {
  handle: SignInHandle;
  finish: () => Promise<OAuthSignInResult>;
}

let activePendingSession: PendingOAuthSession | null = null;

export function submitManualCallbackUrl(rawUrl: string): { ok: boolean; error?: string } {
  if (!activePendingSession) {
    return { ok: false, error: "当前没有等待回调的登录会话，请重新点击登录。" };
  }
  const accepted = activePendingSession.handle.submitUrl(rawUrl);
  if (!accepted) {
    return {
      ok: false,
      error: `回调地址不匹配，预期前缀：${activePendingSession.handle.redirectPrefix}`,
    };
  }
  return { ok: true };
}

export function cancelPendingOAuth(): void {
  activePendingSession?.handle.cancel();
  activePendingSession = null;
}

export async function createOAuthSession(
  kind: AuthKind,
  tabsAdapter?: OAuthTabsAdapter | null,
): Promise<PendingOAuthSession> {
  if (!isOAuthSupportedBrowser()) {
    throw new Error("Safari MV2 不支持扩展内 OAuth 回调，请改用 API Key 或连接 Sip 桌面端。");
  }
  const { verifier, challenge } = await pkcePair();
  const state = randomString(32);

  if (kind === "codex") {
    const authorizeUrl = `${CODEX_AUTHORIZE}?${new URLSearchParams({
      response_type: "code",
      client_id: CODEX_CLIENT_ID,
      redirect_uri: CODEX_REDIRECT,
      scope: CODEX_SCOPES,
      code_challenge: challenge,
      code_challenge_method: "S256",
      id_token_add_organizations: "true",
      codex_cli_simplified_flow: "true",
      state,
      originator: "codex_cli_rs",
    })}`;
    const handle = openSignInFlow(kind, authorizeUrl, CODEX_REDIRECT, tabsAdapter);
    const session: PendingOAuthSession = {
      handle,
      async finish() {
        try {
          const back = await handle.result;
          if (back.searchParams.get("state") !== state) {
            throw new Error("登录 state 校验未通过，请重试。");
          }
          const code = back.searchParams.get("code");
          if (!code) throw new Error(back.searchParams.get("error_description") || "登录未完成");
          const tok = await postToken(
            CODEX_TOKEN,
            new URLSearchParams({
              grant_type: "authorization_code",
              code,
              redirect_uri: CODEX_REDIRECT,
              client_id: CODEX_CLIENT_ID,
              code_verifier: verifier,
            }).toString(),
            "登录 Codex",
          );
          if (!tok.access_token || !tok.refresh_token) throw new Error("Codex 未返回有效凭证");
          const oauth = buildCredentials("codex", tok, { clientId: CODEX_CLIENT_ID });
          return { ok: true, kind, oauth, label: oauth.email || "Codex" };
        } catch (err) {
          return formatOAuthError(kind, err);
        } finally {
          if (activePendingSession === session) activePendingSession = null;
        }
      },
    };
    activePendingSession?.handle.cancel();
    activePendingSession = session;
    return session;
  }

  if (kind === "chatgpt") {
    const nonce = randomString(24);
    const authorizeUrl = `${SIWC_AUTHORIZE}?${new URLSearchParams({
      client_id: "dynamic_agent_client",
      agent_name_hint: "sip-extension",
      ext_agent_host_id: getHostId(),
      response_type: "code",
      redirect_uri: SIWC_REDIRECT,
      resource: SIWC_RESOURCE,
      scope: SIWC_SCOPES,
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: "S256",
    })}`;
    const handle = openSignInFlow(kind, authorizeUrl, SIWC_REDIRECT, tabsAdapter);
    const session: PendingOAuthSession = {
      handle,
      async finish() {
        try {
          const back = await handle.result;
          if (back.searchParams.get("state") !== state) {
            throw new Error("登录 state 校验未通过，请重试。");
          }
          const code = back.searchParams.get("code");
          const clientId = (back.searchParams.get("client_id") || "").trim();
          if (!code) throw new Error(back.searchParams.get("error_description") || "登录未完成");
          if (!clientId) throw new Error("OpenAI 未完成动态客户端注册，请改用 API Key 或稍后重试。");
          const tok = await postToken(
            SIWC_TOKEN,
            new URLSearchParams({
              grant_type: "authorization_code",
              client_id: clientId,
              code,
              code_verifier: verifier,
              redirect_uri: SIWC_REDIRECT,
              resource: SIWC_RESOURCE,
            }).toString(),
            "登录 ChatGPT",
          );
          if (!tok.access_token || !tok.refresh_token || !tok.id_token) {
            throw new Error("OpenAI 未返回完整登录凭证");
          }
          const id = jwtClaims(String(tok.id_token));
          const aud = Array.isArray(id.aud) ? id.aud : [id.aud];
          if (String(id.iss || "").replace(/\/$/, "") !== SIWC_ISSUER || !aud.includes(clientId) || id.nonce !== nonce) {
            throw new Error("登录凭证校验未通过，请重试。");
          }
          if (!String(tok.scope || "").split(/\s+/).includes(SIWC_DIRECT_SCOPE)) {
            throw new Error("当前 ChatGPT 账号暂不支持直接调用模型额度，请改用 API Key。");
          }
          const oauth = buildCredentials("chatgpt", tok, { clientId });
          return { ok: true, kind, oauth, label: oauth.email || "ChatGPT" };
        } catch (err) {
          return formatOAuthError(kind, err);
        } finally {
          if (activePendingSession === session) activePendingSession = null;
        }
      },
    };
    activePendingSession?.handle.cancel();
    activePendingSession = session;
    return session;
  }

  if (kind === "openrouter") {
    const port = 49152 + Math.floor(Math.random() * 16000);
    const redirect = `http://localhost:${port}/callback`;
    const authorizeUrl = `${OPENROUTER_AUTH}?${new URLSearchParams({
      callback_url: redirect,
      code_challenge: challenge,
      code_challenge_method: "S256",
      key_label: "Sip Extension",
      state,
    })}`;
    const handle = openSignInFlow(kind, authorizeUrl, redirect, tabsAdapter);
    const session: PendingOAuthSession = {
      handle,
      async finish() {
        try {
          const back = await handle.result;
          if (back.searchParams.get("state") !== state) throw new Error("授权 state 校验未通过，请重试。");
          const code = back.searchParams.get("code");
          if (!code) throw new Error("OpenRouter 授权未完成");
          const data = await postToken(
            OPENROUTER_EXCHANGE,
            { code, code_verifier: verifier, code_challenge_method: "S256" },
            "授权 OpenRouter",
          );
          if (typeof data.key !== "string" || !data.key) {
            throw new Error("OpenRouter 未返回 Key，请重新授权或手动粘贴 Key。");
          }
          return { ok: true, kind, apiKey: data.key, label: "OpenRouter" };
        } catch (err) {
          return formatOAuthError(kind, err);
        } finally {
          if (activePendingSession === session) activePendingSession = null;
        }
      },
    };
    activePendingSession?.handle.cancel();
    activePendingSession = session;
    return session;
  }

  const port = 49152 + Math.floor(Math.random() * 16000);
  const redirect = `http://127.0.0.1:${port}/callback`;
  const authorizeUrl = `${TOKENDANCE_AUTH}?${new URLSearchParams({
    callback_url: redirect,
    code_challenge: challenge,
    code_challenge_method: "S256",
    app_url: APP_URL,
    key_name: "Sip Extension",
  })}`;
  const handle = openSignInFlow(kind, authorizeUrl, redirect, tabsAdapter);
  const session: PendingOAuthSession = {
    handle,
    async finish() {
      try {
        const back = await handle.result;
        const code = back.searchParams.get("code");
        if (!code) throw new Error("词元跳动授权未完成");
        const data = await postToken(
          TOKENDANCE_EXCHANGE,
          { code, code_verifier: verifier, code_challenge_method: "S256" },
          "授权词元跳动",
        );
        if (typeof data.key !== "string" || !data.key) {
          throw new Error("词元跳动未返回 Key，请重新授权或手动粘贴 Key。");
        }
        return { ok: true, kind, apiKey: data.key, label: "词元跳动" };
      } catch (err) {
        return formatOAuthError(kind, err);
      } finally {
        if (activePendingSession === session) activePendingSession = null;
      }
    },
  };
  activePendingSession?.handle.cancel();
  activePendingSession = session;
  return session;
}

const refreshInFlight = new Map<string, Promise<OAuthCredentials>>();

async function performRefresh(oauth: OAuthCredentials): Promise<OAuthCredentials> {
  try {
    const tok =
      oauth.kind === "codex"
        ? await postToken(
            CODEX_TOKEN,
            {
              client_id: oauth.clientId || CODEX_CLIENT_ID,
              grant_type: "refresh_token",
              refresh_token: oauth.refresh,
              scope: "openid profile email",
            },
            "刷新 Codex 登录",
          )
        : await postToken(
            SIWC_TOKEN,
            new URLSearchParams({
              grant_type: "refresh_token",
              client_id: oauth.clientId,
              refresh_token: oauth.refresh,
              resource: SIWC_RESOURCE,
            }).toString(),
            "刷新 ChatGPT 登录",
          );
    if (!tok.access_token) throw new Error("刷新登录失败，请重新登录或改用 API Key。");
    return buildCredentials(oauth.kind, tok, oauth);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 400 || status === 401) {
      throw new Error(
        `${oauth.kind === "codex" ? "Codex" : "ChatGPT"} 登录已过期，请在设置中重新登录或改用 API Key。`,
      );
    }
    throw err;
  }
}

/** 提前 3 分钟单飞刷新，避免并发请求同时消耗旋转后的 refresh_token。 */
export async function freshOAuthToken(
  oauth: OAuthCredentials,
  onSave: (next: OAuthCredentials) => Promise<void>,
): Promise<OAuthCredentials> {
  if (oauth.expires - Date.now() > REFRESH_MARGIN_MS) return oauth;
  const key = `${oauth.kind}:${oauth.accountId || oauth.clientId}`;
  const existing = refreshInFlight.get(key);
  if (existing) return await existing;
  const task = performRefresh(oauth)
    .then(async (next) => {
      await onSave(next);
      return next;
    })
    .finally(() => {
      refreshInFlight.delete(key);
    });
  refreshInFlight.set(key, task);
  return await task;
}

function splitDataUrl(dataUrl: string): { mime: string; data: string } {
  const m = dataUrl.match(/^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i);
  if (!m) return { mime: "image/jpeg", data: dataUrl };
  return { mime: m[1]!, data: m[2]! };
}

export function buildResponsesContent(turn: ChatTurn): Array<Record<string, unknown>> {
  const textType = turn.role === "assistant" ? "output_text" : "input_text";
  const parts: Array<Record<string, unknown>> = [{ type: textType, text: turn.content }];
  if (turn.role === "user" && turn.images?.length) {
    for (const img of turn.images) {
      const { mime, data } = splitDataUrl(img.dataUrl);
      parts.push({ type: "input_text", text: img.label });
      parts.push({ type: "input_image", image_url: `data:${mime};base64,${data}` });
    }
  }
  return parts;
}

export function buildOAuthResponsesRequest(
  oauth: OAuthCredentials,
  model: string,
  system: string,
  messages: ChatTurn[],
): { url: string; init: RequestInit } {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    Authorization: `Bearer ${oauth.access}`,
  };
  let url = `${CHATGPT_BASE}/responses`;
  if (oauth.kind === "codex") {
    url = `${CODEX_BASE}/responses`;
    if (oauth.accountId) headers["chatgpt-account-id"] = oauth.accountId;
    headers["OpenAI-Beta"] = "responses=experimental";
    headers.originator = "codex_cli_rs";
    headers.version = CODEX_VERSION;
  }
  const input = messages.map((m) => ({
    type: "message",
    role: m.role,
    content: buildResponsesContent(m),
  }));
  return {
    url,
    init: {
      method: "POST",
      headers,
      credentials: "omit",
      body: JSON.stringify({ model, instructions: system, input, store: false, stream: true }),
    },
  };
}

export function parseResponsesDelta(line: string): string {
  if (!line.startsWith("data:")) return "";
  const raw = line.slice(5).trim();
  if (!raw || raw === "[DONE]") return "";
  try {
    const data = JSON.parse(raw) as { type?: string; delta?: string };
    return data.type === "response.output_text.delta" && typeof data.delta === "string"
      ? data.delta
      : "";
  } catch {
    return "";
  }
}
