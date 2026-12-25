/**
 * [INPUT]: buildOrderedScopes、parseScopePrefix、scopeSupportsContent、isLikelySocialUrl 与合成 SettingsSocialPanel。
 * [OUTPUT]: 验证 EveryInfra 检索前缀、订阅链接识别、Key 保存与免费查余额交互闭环。
 * [POS]: EveryInfra 接入的前端回归测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import {
  buildOrderedScopes,
  parseScopePrefix,
  scopeSupportsContent,
} from "../src/components/DiscoverScopeBar";
import { classifyAssistantLink } from "../src/utils/assistantLinks";
import { isLikelySocialUrl } from "../src/utils/format";

test("EveryInfra 检索前缀与订阅链接识别准确", () => {
  expect(parseScopePrefix("web: Rust")).toEqual({ scope: "web", rest: "Rust" });
  expect(parseScopePrefix("news: AI")).toEqual({ scope: "news", rest: "AI" });
  expect(parseScopePrefix("scholar: transformer")).toEqual({ scope: "scholar", rest: "transformer" });
  expect(parseScopePrefix("tg: openai")).toEqual({ scope: "telegram", rest: "openai" });
  expect(parseScopePrefix("threads: zuck")).toEqual({ scope: "threads", rest: "zuck" });
  expect(parseScopePrefix("medium: karpathy")).toEqual({ scope: "medium", rest: "karpathy" });

  expect(scopeSupportsContent("web")).toBe(true);
  expect(scopeSupportsContent("news")).toBe(true);
  expect(scopeSupportsContent("scholar")).toBe(true);
  expect(scopeSupportsContent("telegram")).toBe(true);
  expect(scopeSupportsContent("x", false)).toBe(false);
  expect(scopeSupportsContent("x", true)).toBe(true);
  expect(parseScopePrefix("xhs: 咖啡")).toBe(null);
  expect(parseScopePrefix("xhs: 咖啡", true)).toEqual({ scope: "xiaohongshu", rest: "咖啡" });
  expect(parseScopePrefix("小红书: 咖啡", true)).toEqual({ scope: "xiaohongshu", rest: "咖啡" });
  expect(scopeSupportsContent("xiaohongshu", false)).toBe(false);
  expect(scopeSupportsContent("xiaohongshu", true)).toBe(true);

  const scopesWithoutEi = buildOrderedScopes({
    socialConfig: { everyinfraConfigured: false } as any,
    youtubeSignedIn: false,
    bilibiliSignedIn: false,
    showSocial: true,
  });
  const allWithoutEi = [...scopesWithoutEi.primary, ...scopesWithoutEi.secondary];
  for (const hidden of ["web", "news", "scholar", "telegram", "threads", "substack", "medium", "xiaohongshu"]) {
    expect(allWithoutEi.some((o) => o.id === hidden)).toBe(false);
  }
  for (const free of ["youtube", "bilibili", "reddit", "github", "hn", "bluesky", "blogs", "wechat"]) {
    expect(allWithoutEi.some((o) => o.id === free)).toBe(true);
  }

  const scopesWithEi = buildOrderedScopes({
    socialConfig: { everyinfraConfigured: true } as any,
    youtubeSignedIn: false,
    bilibiliSignedIn: false,
    showSocial: true,
  });
  const allWithEi = [...scopesWithEi.primary, ...scopesWithEi.secondary];
  for (const eiScope of ["web", "news", "scholar", "telegram", "threads", "substack", "medium", "xiaohongshu"]) {
    const found = allWithEi.find((o) => o.id === eiScope);
    expect(found?.connected).toBe(true);
    expect(found?.supportsContent).toBe(true);
  }

  expect(isLikelySocialUrl("https://t.me/openai")).toBe(true);
  expect(isLikelySocialUrl("https://medium.com/@karpathy")).toBe(true);
  expect(isLikelySocialUrl("gnews:AI")).toBe(true);

  expect(
    classifyAssistantLink("https://www.xiaohongshu.com/user/profile/5f3f534a0000000001007a1a", "L."),
  ).toEqual({
    type: "preview",
    target: {
      kind: "social",
      input: "https://www.xiaohongshu.com/user/profile/5f3f534a0000000001007a1a",
      title: "L.",
    },
  });
  expect(
    classifyAssistantLink("https://t.me/openai", "OpenAI"),
  ).toEqual({
    type: "preview",
    target: { kind: "social", input: "https://t.me/openai", title: "OpenAI" },
  });
  expect(
    classifyAssistantLink("https://www.threads.net/@zuck", "Zuck"),
  ).toEqual({
    type: "preview",
    target: { kind: "social", input: "https://www.threads.net/@zuck", title: "Zuck" },
  });
});

test("EveryInfra 设置页支持保存 Key 并免费查余额测试", async () => {
  using app = await open("./EveryInfra.tsx", { platform: "macos", locale: "zh-CN" });
  await app.waitFor("id:settings-tab-everyinfra");
  await app.press("id:settings-tab-everyinfra");
  await app.waitFor("id:social-tab-everyinfra");
  await app.waitFor("text:未配置");
  await app.waitFor("text:不配置也完全不影响日常使用：本地阅读、RSS、播客、YouTube、B 站、HN、Reddit 与 GitHub 均可免 Key 直接使用。");

  await app.type("id:everyinfra-key-input", "ei_test_1234567890");
  await app.press("id:everyinfra-save-btn");

  await app.waitFor("text:SAVED:ei_test_1234567890");
  await app.waitFor("text:已配置（ei_t••••7890）");
  await app.waitFor("id:everyinfra-quick-try");
  await app.waitFor("id:everyinfra-test-result");
  await app.waitFor("text:✓ EveryInfra 已连通 · 余额 $12.50 · 限速 180 次/分 · 42ms");
  await app.waitFor("text:TESTS:1");

  await app.press("id:everyinfra-test-btn");
  await app.waitFor("text:TESTS:2");
});
