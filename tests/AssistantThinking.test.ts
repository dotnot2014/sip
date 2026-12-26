/**
 * [INPUT]: depends on expect, test from "nsh/test"; ASSISTANT_PRESETS, ASSISTANT_TEMPLATES from ../src/utils/assistantPersonas; ASSISTANT_THINKING_BANKS, ASSISTANT_THINKING_STEP_SEC, allocateThinkingSeed, pickAssistantThinkingLine from ../src/utils/assistantThinking; ResolvedUiLocale from ../src/utils/i18n
 * [OUTPUT]: verifies 4-locale × (3 core presets + 6 templates) coverage, zero emojis, zero persona name prefixes, beat rotation without adjacent repeats, late-night copy gating, picks vs chat mode separation, unknown persona fallback, and unique consecutive seeds
 * [POS]: Regression suite for Learning Assistant playful persona thinking copy
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { ASSISTANT_PRESETS, ASSISTANT_TEMPLATES } from "../src/utils/assistantPersonas";
import {
  ASSISTANT_THINKING_BANKS,
  ASSISTANT_THINKING_STEP_SEC,
  allocateThinkingSeed,
  pickAssistantThinkingLine,
} from "../src/utils/assistantThinking";
import type { ResolvedUiLocale } from "../src/utils/i18n";

const ALL_SPECS = [...ASSISTANT_PRESETS, ...ASSISTANT_TEMPLATES];
const LOCALES: readonly ResolvedUiLocale[] = ["zh-CN", "zh-TW", "en", "ja"];
const EMOJI_RE = /\p{Extended_Pictographic}/u;

test("all 4 locales provide complete, non-empty, emoji-free, prefix-free banks for all 3 presets and 6 templates", () => {
  expect(ASSISTANT_PRESETS.length).toBe(3);
  expect(ASSISTANT_TEMPLATES.length).toBe(6);

  for (const loc of LOCALES) {
    const banks = ASSISTANT_THINKING_BANKS[loc];
    for (const preset of ALL_SPECS) {
      const bank = banks[preset.id];
      expect(bank).toBeTruthy();
      expect(bank.opening.length).toBeGreaterThanOrEqual(3);
      expect(bank.quips.length).toBeGreaterThanOrEqual(4);
      expect(bank.deep.length).toBeGreaterThanOrEqual(2);
      expect(bank.picks.length).toBeGreaterThanOrEqual(2);
      expect(bank.lateNight.length).toBeGreaterThanOrEqual(2);

      const allLines = [
        ...bank.opening,
        ...bank.quips,
        ...bank.deep,
        ...bank.picks,
        ...bank.lateNight,
      ];
      for (const line of allLines) {
        expect(line.trim().length).toBeGreaterThan(0);
        expect(EMOJI_RE.test(line)).toBe(false);
        expect(line.startsWith(preset.defaultName)).toBe(false);
      }
    }
  }
});

test("beat rotation progresses cleanly across elapsed seconds with no adjacent repeats", () => {
  const step = ASSISTANT_THINKING_STEP_SEC;
  for (const preset of ALL_SPECS) {
    for (const loc of LOCALES) {
      const seen = [0, 1, 2, 3, 4, 5].map((beat) =>
        pickAssistantThinkingLine({
          personaId: preset.id,
          mode: "chat",
          elapsedSec: beat * step,
          seed: 0,
          locale: loc,
          hour: 14,
        }),
      );
      for (let i = 1; i < seen.length; i++) {
        expect(seen[i]).not.toBe(seen[i - 1]);
      }
    }
  }
});

test("late-night hours surface lateNight copy on beat 2 while daytime hours stay on quips", () => {
  const bank = ASSISTANT_THINKING_BANKS["zh-CN"]["panda-kungfu"]!;
  for (const hour of [23, 0, 1, 4]) {
    const line = pickAssistantThinkingLine({
      personaId: "panda-kungfu",
      mode: "chat",
      elapsedSec: ASSISTANT_THINKING_STEP_SEC * 2,
      seed: 0,
      locale: "zh-CN",
      hour,
    });
    expect(bank.lateNight.includes(line)).toBe(true);
  }
  for (const hour of [5, 10, 15, 22]) {
    const line = pickAssistantThinkingLine({
      personaId: "panda-kungfu",
      mode: "chat",
      elapsedSec: ASSISTANT_THINKING_STEP_SEC * 2,
      seed: 0,
      locale: "zh-CN",
      hour,
    });
    expect(bank.quips.includes(line)).toBe(true);
  }
});

test("picks mode draws from picks lines on opening beats, separate from chat mode", () => {
  const bank = ASSISTANT_THINKING_BANKS["zh-CN"]["otter-angler"]!;
  const pick0 = pickAssistantThinkingLine({
    personaId: "otter-angler",
    mode: "picks",
    elapsedSec: 0,
    seed: 1,
    locale: "zh-CN",
    hour: 12,
  });
  const pick1 = pickAssistantThinkingLine({
    personaId: "otter-angler",
    mode: "picks",
    elapsedSec: ASSISTANT_THINKING_STEP_SEC,
    seed: 1,
    locale: "zh-CN",
    hour: 12,
  });
  const chat0 = pickAssistantThinkingLine({
    personaId: "otter-angler",
    mode: "chat",
    elapsedSec: 0,
    seed: 1,
    locale: "zh-CN",
    hour: 12,
  });
  expect(bank.picks.includes(pick0)).toBe(true);
  expect(bank.picks.includes(pick1)).toBe(true);
  expect(pick1).not.toBe(pick0);
  expect(bank.opening.includes(chat0)).toBe(true);
  expect(pick0).not.toBe(chat0);
});

test("unknown or missing personaId cleanly falls back to shiba-editor", () => {
  const fallback = pickAssistantThinkingLine({
    personaId: "non-existent-persona",
    mode: "chat",
    elapsedSec: 0,
    seed: 2,
    locale: "en",
    hour: 12,
  });
  const missing = pickAssistantThinkingLine({
    personaId: null,
    mode: "chat",
    elapsedSec: 0,
    seed: 2,
    locale: "en",
    hour: 12,
  });
  const shiba = pickAssistantThinkingLine({
    personaId: "shiba-editor",
    mode: "chat",
    elapsedSec: 0,
    seed: 2,
    locale: "en",
    hour: 12,
  });
  expect(fallback).toBe(shiba);
  expect(missing).toBe(shiba);
});

test("allocateThinkingSeed produces distinct values across consecutive calls", () => {
  let prev = allocateThinkingSeed();
  for (let i = 0; i < 20; i++) {
    const next = allocateThinkingSeed();
    expect(next).not.toBe(prev);
    prev = next;
  }
});
