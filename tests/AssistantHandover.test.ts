/**
 * [INPUT]: depends on expect, test from "nsh/test"; ASSISTANT_PRESETS, ASSISTANT_TEMPLATES from ../src/utils/assistantPersonas; ASSISTANT_HANDOVER_BANKS, buildAssistantHandoverTopics, createAssistantHandoverGreeting, pickAssistantHandoverLine, resetAssistantHandoverHistoryForTest from ../src/utils/assistantHandover; ResolvedUiLocale from ../src/utils/i18n
 * [OUTPUT]: verifies 4-locale × 9-persona handover bank volume, zero emojis, zero hardcoded default names, {prev} interpolation, anti-repetition ring buffer, time-of-day gating, contextual topic chips, title clipping, and starter rotation
 * [POS]: Regression suite for Learning Assistant switch handover greetings and clickable topic suggestions
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { ASSISTANT_PRESETS, ASSISTANT_TEMPLATES } from "../src/utils/assistantPersonas";
import {
  ASSISTANT_HANDOVER_BANKS,
  buildAssistantHandoverTopics,
  createAssistantHandoverGreeting,
  pickAssistantHandoverLine,
  resetAssistantHandoverHistoryForTest,
} from "../src/utils/assistantHandover";
import type { ResolvedUiLocale } from "../src/utils/i18n";

const ALL_SPECS = [...ASSISTANT_PRESETS, ...ASSISTANT_TEMPLATES];
const LOCALES: readonly ResolvedUiLocale[] = ["zh-CN", "zh-TW", "en", "ja"];
const EMOJI_RE = /\p{Extended_Pictographic}/u;

test("all 4 locales provide rich, emoji-free, name-agnostic handover banks for all 9 personas", () => {
  expect(ASSISTANT_PRESETS.length).toBe(3);
  expect(ASSISTANT_TEMPLATES.length).toBe(6);

  for (const loc of LOCALES) {
    const banks = ASSISTANT_HANDOVER_BANKS[loc];
    const isZh = loc === "zh-CN" || loc === "zh-TW";
    for (const preset of ALL_SPECS) {
      const bank = banks[preset.id];
      expect(bank).toBeTruthy();
      expect(bank.general.length).toBeGreaterThanOrEqual(isZh ? 8 : 6);
      expect(bank.continuing.length).toBeGreaterThanOrEqual(isZh ? 5 : 4);
      expect(bank.fromPeer.length).toBeGreaterThanOrEqual(3);
      expect(bank.morning.length).toBeGreaterThanOrEqual(2);
      expect(bank.evening.length).toBeGreaterThanOrEqual(2);
      expect(bank.lateNight.length).toBeGreaterThanOrEqual(2);
      expect(bank.starters.length).toBeGreaterThanOrEqual(isZh ? 5 : 4);

      for (const peerLine of bank.fromPeer) {
        expect(peerLine.includes("{prev}")).toBe(true);
      }

      const allNonPeer = [
        ...bank.general,
        ...bank.continuing,
        ...bank.morning,
        ...bank.evening,
        ...bank.lateNight,
      ];
      for (const line of allNonPeer) {
        expect(line.trim().length).toBeGreaterThan(0);
        expect(EMOJI_RE.test(line)).toBe(false);
        expect(line.includes("{prev}")).toBe(false);
        expect(line.startsWith(preset.defaultName)).toBe(false);
        expect(line.includes(preset.defaultName)).toBe(false);
      }

      for (const starter of bank.starters) {
        expect(starter.label.trim().length).toBeGreaterThan(0);
        expect(starter.prompt.trim().length).toBeGreaterThan(0);
        expect(EMOJI_RE.test(starter.label)).toBe(false);
        expect(EMOJI_RE.test(starter.prompt)).toBe(false);
      }
    }
  }
});

test("fromPeer lines interpolate previousPersonaName cleanly with zero leftover placeholders", () => {
  resetAssistantHandoverHistoryForTest();
  const line = pickAssistantHandoverLine({
    personaId: "cat-scholar",
    personaName: "橘博士",
    previousPersonaName: "柴主编",
    hasHistory: true,
    locale: "zh-CN",
    hour: 14,
  });
  expect(line.includes("{prev}")).toBe(false);
  expect(line.includes("柴主编")).toBe(true);
});

test("12 consecutive picks avoid back-to-back repeats and yield high variety", () => {
  resetAssistantHandoverHistoryForTest();
  const seen: string[] = [];
  for (let i = 0; i < 12; i++) {
    const line = pickAssistantHandoverLine({
      personaId: "shiba-editor",
      personaName: "柴主编",
      previousPersonaName: "橘博士",
      hasHistory: true,
      locale: "zh-CN",
      hour: 14,
    });
    if (seen.length > 0) {
      expect(line).not.toBe(seen[seen.length - 1]);
    }
    seen.push(line);
  }
  expect(new Set(seen).size).toBeGreaterThanOrEqual(10);
});

test("time-of-day gating and hasHistory gating keep handover lines contextually accurate", () => {
  resetAssistantHandoverHistoryForTest();
  const bank = ASSISTANT_HANDOVER_BANKS["zh-CN"]["owl-night"]!;

  for (let i = 0; i < 15; i++) {
    const lateLine = pickAssistantHandoverLine({
      personaId: "owl-night",
      personaName: "夜航",
      hasHistory: false,
      locale: "zh-CN",
      hour: 1,
    });
    expect(bank.morning.includes(lateLine)).toBe(false);
    expect(bank.evening.includes(lateLine)).toBe(false);
    expect(bank.continuing.includes(lateLine)).toBe(false);
  }

  resetAssistantHandoverHistoryForTest();
  for (let i = 0; i < 15; i++) {
    const dayLine = pickAssistantHandoverLine({
      personaId: "owl-night",
      personaName: "夜航",
      hasHistory: false,
      locale: "zh-CN",
      hour: 13,
    });
    expect(bank.morning.includes(dayLine)).toBe(false);
    expect(bank.evening.includes(dayLine)).toBe(false);
    expect(bank.lateNight.includes(dayLine)).toBe(false);
    expect(bank.continuing.includes(dayLine)).toBe(false);
  }
});

test("custom persona with templateId inherits matching template bank and falls back cleanly when unknown", () => {
  resetAssistantHandoverHistoryForTest();
  const customTplLine = pickAssistantHandoverLine({
    personaId: "custom-abc",
    templateId: "otter-angler",
    personaName: "钓友阿明",
    hasHistory: false,
    locale: "zh-CN",
    hour: 14,
  });
  expect(ASSISTANT_HANDOVER_BANKS["zh-CN"]["otter-angler"]!.general.includes(customTplLine)).toBe(true);

  resetAssistantHandoverHistoryForTest();
  const fallbackLine = pickAssistantHandoverLine({
    personaId: "unknown-xyz",
    templateId: "missing-tpl",
    personaName: "未知",
    hasHistory: false,
    locale: "en",
    hour: 14,
  });
  expect(ASSISTANT_HANDOVER_BANKS.en["shiba-editor"]!.general.includes(fallbackLine)).toBe(true);
});

test("buildAssistantHandoverTopics produces 2 distinct emoji-free topics with context awareness and title clipping", () => {
  resetAssistantHandoverHistoryForTest();

  const withArticle = buildAssistantHandoverTopics({
    personaId: "shiba-editor",
    personaName: "柴主编",
    hasHistory: true,
    activeArticleTitle: "一篇非常非常非常长需要自动截断避免撑爆窄窗口的文章标题",
    locale: "zh-CN",
    hour: 14,
  });
  expect(withArticle.length).toBe(2);
  expect(withArticle[0]!.label).not.toBe(withArticle[1]!.label);
  expect(withArticle.some((topic) => topic.label.includes("…"))).toBe(true);
  for (const topic of withArticle) {
    expect(EMOJI_RE.test(topic.label)).toBe(false);
    expect(EMOJI_RE.test(topic.prompt)).toBe(false);
  }

  const withHighlights = buildAssistantHandoverTopics({
    personaId: "cat-scholar",
    personaName: "橘博士",
    hasHistory: false,
    hasHighlights: true,
    locale: "zh-CN",
    hour: 14,
  });
  expect(withHighlights.length).toBe(2);
  expect(withHighlights.some((topic) => topic.kind === "ask" && topic.icon === "highlight")).toBe(true);

  const starterSets = new Set<string>();
  for (let i = 0; i < 4; i++) {
    const topics = buildAssistantHandoverTopics({
      personaId: "fox-host",
      personaName: "狐台长",
      hasHistory: false,
      locale: "zh-CN",
      hour: 14,
    });
    expect(topics.length).toBe(2);
    expect(topics[0]!.label).not.toBe(topics[1]!.label);
    starterSets.add(topics.map((topic) => topic.label).join("|"));
  }
  expect(starterSets.size).toBeGreaterThanOrEqual(3);
});

test("createAssistantHandoverGreeting emits unique ids with text and 2 topic chips", () => {
  resetAssistantHandoverHistoryForTest();
  const g1 = createAssistantHandoverGreeting({
    personaId: "capybara-zen",
    personaName: "卡皮巴拉",
    previousPersonaName: "柴主编",
    hasHistory: false,
    locale: "zh-CN",
    hour: 10,
  }, 1000);
  const g2 = createAssistantHandoverGreeting({
    personaId: "capybara-zen",
    personaName: "卡皮巴拉",
    previousPersonaName: "柴主编",
    hasHistory: false,
    locale: "zh-CN",
    hour: 10,
  }, 1001);
  expect(g1.id).not.toBe(g2.id);
  expect(g1.text.length).toBeGreaterThan(0);
  expect(g2.text.length).toBeGreaterThan(0);
  expect(g1.text).not.toBe(g2.text);
  expect(g1.topics.length).toBe(2);
});
