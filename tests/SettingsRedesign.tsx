/**
 * [INPUT]: 固定简体中文。区分手动刷新和前台补查。用合成多款图标解锁与首次切换失败回执和模拟持久化验证选图。记录本机工具调用次数，不运行任何 CLI。真实启动接口与内存中模拟的本机 Agent（Claude Code 3 档 / OpenCode 30 档）及设置持久化。
 * [OUTPUT]: 为 SettingsRedesign.test.tsx 提供隔离的设置中心测试窗口。
 * [POS]: 验证大量模型折叠搜索、场景路由搜索与设置左栏全局搜索跳转。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, Storage } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi, type AppIconId } from "../src/api/client";
import { setAppUiLanguage } from "../src/store/appStore";
import { pendingIcon } from "../src/store/appIcons";
import { SipShell } from "../src/components/SipShell";
import type { LocalAgentInfo, UnifiedSettings } from "../src/types";

const OPENCODE_MODELS = [
  "alibaba-token-plan-cn/deepseek-v4-flash-0731",
  "alibaba-token-plan-cn/deepseek-v4-flash-0731-low",
  "alibaba-token-plan-cn/deepseek-v4-flash-0731-high",
  "alibaba-token-plan-cn/deepseek-v4-flash-0731-max",
  "alibaba-token-plan-cn/deepseek-v4-flash-0731-default",
  "alibaba-token-plan-cn/deepseek-v4-pro",
  "alibaba-token-plan-cn/deepseek-v4-pro-low",
  "alibaba-token-plan-cn/deepseek-v4-pro-high",
  "alibaba-token-plan-cn/deepseek-v4-pro-max",
  "alibaba-token-plan-cn/deepseek-v4-pro-default",
  "alibaba-token-plan-cn/deepseek-v4-pro-0813",
  "alibaba-token-plan-cn/deepseek-v4-pro-0813-low",
  "alibaba-token-plan-cn/deepseek-v4-pro-0813-high",
  "alibaba-token-plan-cn/deepseek-v4-pro-0813-max",
  "alibaba-token-plan-cn/deepseek-v4-pro-0813-default",
  "alibaba-token-plan-cn/deepseek-v4.1-flash",
  "alibaba-token-plan-cn/deepseek-v4.1-flash-low",
  "alibaba-token-plan-cn/deepseek-v4.1-flash-high",
  "alibaba-token-plan-cn/deepseek-v4.1-flash-max",
  "alibaba-token-plan-cn/deepseek-v4.1-flash-default",
  "alibaba-token-plan-cn/deepseek-v4.1-flash-1017",
  "alibaba-token-plan-cn/deepseek-v4.1-flash-1017-low",
  "alibaba-token-plan-cn/deepseek-v4.1-flash-1017-high",
  "alibaba-token-plan-cn/deepseek-v4.1-flash-1017-max",
  "alibaba-token-plan-cn/deepseek-v4.1-flash-1017-default",
  "alibaba-token-plan-cn/glm-5.1",
  "alibaba-token-plan-cn/glm-5.1-low",
  "alibaba-token-plan-cn/glm-5.1-high",
  "anthropic/claude-sonnet-4-5",
  "anthropic/claude-opus-4-1",
];

const CLAUDE_MODELS = ["sonnet", "opus", "haiku"];
const CODEX_MODELS = ["gpt-5.6-codex"];

const MOCK_AGENTS: LocalAgentInfo[] = [
  { id: "cli-claude", kind: "claude", name: "Claude Code", path: "/usr/local/bin/claude", version: "2.1.0", login: "ready" },
  { id: "cli-codex", kind: "codex", name: "Codex CLI", path: "/usr/local/bin/codex", version: "0.121.0", login: "ready" },
  { id: "cli-opencode", kind: "opencode", name: "OpenCode", path: "/usr/local/bin/opencode", version: "v2.0.16", login: "ready" },
];

let chosenIcon: AppIconId = "orange";
let iconChecks = 0;
let strawAttempts = 0;
sipApi.appIcons = async action => {
  // 启动时也会静默读取图鉴。只让指定的刷新推进合成进度。
  const previous = iconChecks;
  if (action === "collection") {
    if (await Storage.getItem("fixture.iconLifecycle")) iconChecks++;
    else if (pendingIcon()) {
      if (chosenIcon === "classic") iconChecks = 2;
      else if (chosenIcon === "apricot") iconChecks = 3;
    }
  }
  if (action !== "collection" && action !== "restore") {
    if (action === "straw" && iconChecks >= 3) {
      if (++strawAttempts === 1) throw new Error("switch failed");
    } else if (action !== "classic" && action !== "orange" && !(action === "apricot" && iconChecks >= 2)) {
      throw new Error("locked");
    }
    chosenIcon = action;
  }
  return {
    selected: chosenIcon,
    colors: ["rose"], tracks: [300, 129, 0], today: true,
    newly: previous === iconChecks ? [] : iconChecks === 2 ? ["apricot"] : iconChecks === 3 ? ["porcelain", "straw"] : [],
    items: [
      { id: "apricot", value: iconChecks >= 2 ? 3 : 2, goal: 3, unlocked: iconChecks >= 2 },
      { id: "porcelain", value: iconChecks >= 3 ? 5 : 1, goal: 5, unlocked: iconChecks >= 3 },
      { id: "straw", value: iconChecks >= 3 ? 3 : 1, goal: 3, unlocked: iconChecks >= 3 },
      { id: "blocks", value: 4, goal: 7, unlocked: false },
    ],
  };
};

let memSettings: UnifiedSettings | null = null;
let memInitPromise: Promise<UnifiedSettings> | null = null;
const origBootstrap = sipApi.bootstrap;
const origGetSettings = sipApi.getSettings;

function patchSettings(u: UnifiedSettings): UnifiedSettings {
  const prevSub = (u.subcast ?? {}) as Record<string, unknown>;
  const prevProvs = (prevSub.providers as Record<string, Record<string, unknown>> | undefined) ?? {};
  return {
    ...u,
    subcast: {
      ...prevSub,
      defaultProvider: (typeof prevSub.defaultProvider === "string" && prevSub.defaultProvider) || "cli-opencode",
      providers: {
        ...prevProvs,
        "cli-claude": { ...(prevProvs["cli-claude"] ?? {}), id: "cli-claude", protocol: "cli", model: "", models: CLAUDE_MODELS },
        "cli-codex": {
          ...(prevProvs["cli-codex"] ?? {}),
          id: "cli-codex",
          protocol: "cli",
          model: "gpt-5.6-codex",
          models: CODEX_MODELS,
          modelEfforts: { "gpt-5.6-codex": ["low", "medium", "high", "xhigh"] },
        },
        "cli-opencode": { ...(prevProvs["cli-opencode"] ?? {}), id: "cli-opencode", protocol: "cli", model: "", models: OPENCODE_MODELS },
      },
    },
  };
}

function ensureMemSettings(seed?: UnifiedSettings): Promise<UnifiedSettings> {
  if (memSettings) return Promise.resolve(memSettings);
  if (seed) {
    memSettings = patchSettings(seed);
    return Promise.resolve(memSettings);
  }
  if (!memInitPromise) {
    memInitPromise = origGetSettings().then((raw) => {
      if (!memSettings) memSettings = patchSettings(raw);
      return memSettings;
    });
  }
  return memInitPromise;
}

sipApi.bootstrap = async () => {
  const res = await origBootstrap();
  const s = await ensureMemSettings(res.settings);
  return { ...res, settings: s };
};
sipApi.getSettings = async () => ensureMemSettings();
sipApi.saveSettings = async (payload) => {
  const cur = await ensureMemSettings();
  memSettings = {
    ...cur,
    sip: payload.sip ? { ...cur.sip, ...payload.sip } : cur.sip,
    subcast: payload.subcast ? { ...cur.subcast, ...payload.subcast } : cur.subcast,
    useCohere: payload.useCohere ?? cur.useCohere,
  };
  return memSettings;
};
sipApi.detectAgents = async (background) => {
  await Storage.setItem("fixture.scan", background ? "background" : "manual");
  return { agents: MOCK_AGENTS };
};
let checks = 0;
sipApi.checkAgentUpdates = async () => {
  await Storage.setItem("fixture.checked", String(++checks));
  return { checkedAt: 1, updates: checks > 1 ? [] : [{
    kind: "claude", id: "cli-claude", name: "Claude Code", installedVersion: "2.1.0",
    latestVersion: "2.2.0", command: "模拟", binaryPath: "mock", realPath: "mock", runnable: true,
  }] };
};
sipApi.runAgentUpdate = async (kind) => {
  await Storage.setItem("fixture.executed", kind);
  return { kind, ok: true, installedVersion: "2.2.0", command: "模拟", output: "" };
};
sipApi.getAgentPoolStatus = async () => ({ pools: [], maxConcurrency: 3 });

void setAppUiLanguage("zh-CN");
mount(() => (
  <Window id="main" title="Sip" defaultSize={{ width: 1380, height: 860 }} titleBar={{ style: "hidden", height: 36 }}>
    <SipShell />
  </Window>
));
