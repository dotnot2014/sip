/**
 * [INPUT]: standalone/llmClient.ts and standalone/providers.ts.
 * [OUTPUT]: Verifies all 5 LLM protocol request builders, stream delta parsers, multimodal images, Ollama num_ctx/403 hints, and tier priority.
 * [POS]: Unit test suite for standalone LLM transport.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildModelsListRequest,
  buildProviderRequest,
  callStandaloneLlm,
  parseModelsListResponse,
  parseStreamLine,
} from "../src/lib/standalone/llmClient.ts";
import {
  STANDALONE_PROVIDER_PRESETS,
  modeOfAccount,
  pickActiveAccount,
  sanitizeStandaloneConfig,
} from "../src/lib/standalone/providers.ts";

test("provider preset ordering prioritizes OAuth > mainstream API > local", () => {
  const tiers = STANDALONE_PROVIDER_PRESETS.map((p) => p.tier);
  const firstApi = tiers.indexOf("api");
  const firstLocal = tiers.indexOf("local");
  assert.ok(firstApi > 0 && tiers.slice(0, firstApi).every((t) => t === "oauth"));
  assert.ok(firstLocal > firstApi && tiers.slice(firstLocal).every((t) => t === "local"));
});

test("pickActiveAccount prefers OAuth over API and API over local Ollama", () => {
  const cfg = sanitizeStandaloneConfig({
    activeProviderId: "",
    activeModel: "",
    accounts: {
      ollama: { id: "ollama", name: "Ollama", protocol: "ollama", baseUrl: "http://127.0.0.1:11434/api/chat", model: "qwen3.5", apiKey: "", enabled: true },
      deepseek: { id: "deepseek", name: "DeepSeek", protocol: "openai", baseUrl: "https://api.deepseek.com/v1/chat/completions", model: "deepseek-flash", apiKey: "sk-ds", enabled: true },
      chatgpt: {
        id: "chatgpt",
        name: "ChatGPT",
        protocol: "responses",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-5.6-luna",
        apiKey: "",
        oauth: { kind: "chatgpt", clientId: "c1", access: "tok", refresh: "ref", expires: Date.now() + 60_000 },
        enabled: true,
      },
    },
  });
  const picked = pickActiveAccount(cfg);
  assert.equal(picked?.id, "chatgpt");
  assert.equal(modeOfAccount(picked), "oauth");
});

test("buildProviderRequest constructs all 5 wire formats including multimodal image parts", () => {
  const img = { label: "[图 1]", dataUrl: "data:image/jpeg;base64,AAAA" };
  const turn = { role: "user" as const, content: "Explain", images: [img] };

  // OpenAI / DeepSeek
  const ds = buildProviderRequest(
    { id: "deepseek", name: "DeepSeek", protocol: "openai", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-flash", apiKey: "sk-1", enabled: true },
    "deepseek-flash",
    "sys",
    [turn],
  );
  assert.equal(ds.url, "https://api.deepseek.com/v1/chat/completions");
  const dsBody = JSON.parse(String(ds.init.body));
  assert.deepEqual(dsBody.thinking, { type: "disabled" });
  assert.equal(dsBody.messages[1].content[2].type, "image_url");

  // Anthropic
  const an = buildProviderRequest(
    { id: "anthropic", name: "Anthropic", protocol: "anthropic", baseUrl: "https://api.anthropic.com/v1/messages", model: "claude-sonnet-5", apiKey: "sk-a", enabled: true },
    "claude-sonnet-5",
    "sys",
    [turn],
  );
  assert.equal((an.init.headers as Record<string, string>)["anthropic-dangerous-direct-browser-access"], "true");
  const anBody = JSON.parse(String(an.init.body));
  assert.equal(anBody.messages[0].content[2].type, "image");

  // Gemini
  const gm = buildProviderRequest(
    { id: "google-gemini", name: "Gemini", protocol: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-3.5-flash", apiKey: "gm-k", enabled: true },
    "gemini-3.5-flash",
    "sys",
    [turn],
  );
  assert.match(gm.url, /gemini-3\.5-flash:streamGenerateContent\?alt=sse$/);
  const gmBody = JSON.parse(String(gm.init.body));
  assert.equal(gmBody.contents[0].parts[2].inline_data.mime_type, "image/jpeg");

  // Ollama sets num_ctx 32768
  const ol = buildProviderRequest(
    { id: "ollama", name: "Ollama", protocol: "ollama", baseUrl: "http://127.0.0.1:11434/api/chat", model: "qwen3.5", apiKey: "", enabled: true },
    "qwen3.5",
    "sys",
    [turn],
  );
  const olBody = JSON.parse(String(ol.init.body));
  assert.equal(olBody.options.num_ctx, 32768);
  assert.equal(olBody.messages[1].images[0], "AAAA");

  // OAuth Responses API
  const rp = buildProviderRequest(
    {
      id: "codex",
      name: "Codex",
      protocol: "responses",
      baseUrl: "https://chatgpt.com/backend-api/codex",
      model: "gpt-5.6-sol",
      apiKey: "",
      oauth: { kind: "codex", clientId: "cid", access: "acc", refresh: "ref", expires: Date.now() + 99_000, accountId: "acct-1" },
      enabled: true,
    },
    "gpt-5.6-sol",
    "sys",
    [turn],
  );
  assert.match(rp.url, /\/backend-api\/codex\/responses$/);
  assert.equal((rp.init.headers as Record<string, string>)["chatgpt-account-id"], "acct-1");
});

test("parseStreamLine extracts deltas across all 5 protocols", () => {
  assert.equal(parseStreamLine("openai", 'data: {"choices":[{"delta":{"content":"你好"}}]}'), "你好");
  assert.equal(parseStreamLine("responses", 'data: {"type":"response.output_text.delta","delta":"Hi"}'), "Hi");
  assert.equal(parseStreamLine("anthropic", 'data: {"type":"content_block_delta","delta":{"text":"Claude"}}'), "Claude");
  assert.equal(parseStreamLine("gemini", 'data: {"candidates":[{"content":{"parts":[{"text":"Gem"}]}}]}'), "Gem");
  assert.equal(parseStreamLine("ollama", '{"message":{"content":"Local"}}'), "Local");
  assert.equal(parseStreamLine("openai", "data: [DONE]"), "");
});

test("Ollama HTTP 403 surfaces OLLAMA_ORIGINS guidance", async () => {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("forbidden", { status: 403 });
  try {
    await assert.rejects(
      () =>
        callStandaloneLlm({
          account: { id: "ollama", name: "Ollama", protocol: "ollama", baseUrl: "http://127.0.0.1:11434/api/chat", model: "qwen3.5", apiKey: "", enabled: true },
          system: "sys",
          messages: [{ role: "user", content: "hi" }],
        }),
      /OLLAMA_ORIGINS/,
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("buildModelsListRequest and parseModelsListResponse support OpenAI, Gemini, Anthropic, and Ollama", () => {
  const oa = buildModelsListRequest({
    id: "deepseek", name: "DeepSeek", protocol: "openai",
    baseUrl: "https://api.deepseek.com/v1/chat/completions", model: "deepseek-flash", apiKey: "sk-ds", enabled: true,
  });
  assert.equal(oa.url, "https://api.deepseek.com/v1/models");
  assert.equal((oa.init.headers as Record<string, string>).Authorization, "Bearer sk-ds");
  assert.deepEqual(
    parseModelsListResponse("openai", { data: [{ id: "deepseek-pro" }, { id: "deepseek-flash" }, { id: "deepseek-pro" }] }),
    ["deepseek-flash", "deepseek-pro"],
  );

  const gm = buildModelsListRequest({
    id: "google-gemini", name: "Gemini", protocol: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-3.5-flash", apiKey: "gm-k", enabled: true,
  });
  assert.equal(gm.url, "https://generativelanguage.googleapis.com/v1beta/models");
  assert.equal((gm.init.headers as Record<string, string>)["X-goog-api-key"], "gm-k");
  assert.deepEqual(
    parseModelsListResponse("gemini", { models: [{ name: "models/gemini-3.5-flash" }, { name: "models/gemini-3.1-pro" }] }),
    ["gemini-3.1-pro", "gemini-3.5-flash"],
  );

  const an = buildModelsListRequest({
    id: "anthropic", name: "Anthropic", protocol: "anthropic",
    baseUrl: "https://api.anthropic.com/v1/messages", model: "claude-haiku-4-5", apiKey: "sk-ant", enabled: true,
  });
  assert.equal(an.url, "https://api.anthropic.com/v1/models");
  assert.equal((an.init.headers as Record<string, string>)["x-api-key"], "sk-ant");
  assert.deepEqual(
    parseModelsListResponse("anthropic", { data: [{ id: "claude-sonnet-5" }] }),
    ["claude-sonnet-5"],
  );

  const ol = buildModelsListRequest({
    id: "ollama", name: "Ollama", protocol: "ollama",
    baseUrl: "http://127.0.0.1:11434/api/chat", model: "qwen3.5", apiKey: "", enabled: true,
  });
  assert.equal(ol.url, "http://127.0.0.1:11434/api/tags");
  assert.deepEqual(
    parseModelsListResponse("ollama", { models: [{ name: "qwen3.5:latest" }, { name: "gemma4:latest" }] }),
    ["gemma4:latest", "qwen3.5:latest"],
  );
});
