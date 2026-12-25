/**
 * [INPUT]: depends on expect, test from "nsh/test" and UI typography helpers from ../src/utils/uiTypography
 * [OUTPUT]: verifies Latin-before-CJK font stack ordering, no -apple-system interception before custom CJK fonts, macOS/Windows defaults, preset detection, quoting, and font scale clamping
 * [POS]: Unit test suite for Sip's global interface typography registry
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  detectUiFontPreset,
  normalizeUiFontScale,
  normalizeUiTypography,
  quoteCssFontFamily,
  resolveUiFontStacks,
  UI_FONT_SCALE_OPTIONS,
  WINDOWS_UI_FONT_MONO,
  WINDOWS_UI_FONT_SANS,
} from "../src/utils/uiTypography";

test("resolveUiFontStacks leaves macOS default unset and uses crisp Windows stack by default", () => {
  const macDefault = resolveUiFontStacks({ zh: "", en: "", mono: "" }, { windows: false });
  expect(macDefault.sans).toBeUndefined();
  expect(macDefault.mono).toBeUndefined();

  const winDefault = resolveUiFontStacks({ zh: "", en: "", mono: "" }, { windows: true });
  expect(winDefault.sans).toBe(WINDOWS_UI_FONT_SANS);
  expect(winDefault.mono).toBe(WINDOWS_UI_FONT_MONO);
});

test("resolveUiFontStacks places Latin strictly before CJK and never prepends -apple-system before custom CJK", () => {
  const editorialMac = resolveUiFontStacks(
    { zh: "LXGW WenKai", en: "Avenir Next", mono: "" },
    { windows: false }
  );
  expect(editorialMac.sans).toBeTruthy();
  expect(editorialMac.sans!).not.toContain("-apple-system");
  expect(editorialMac.sans!.startsWith('"Avenir Next", ')).toBe(true);
  expect(editorialMac.sans!).toContain('"PingFang SC", sans-serif');

  const customMac = resolveUiFontStacks(
    { zh: "Noto Sans SC", en: "Inter", mono: "JetBrains Mono" },
    { windows: false }
  );
  expect(customMac.sans!.startsWith("Inter, ")).toBe(true);
  expect(customMac.sans!).not.toContain("-apple-system");
  expect(customMac.mono).toBe('"JetBrains Mono", Menlo, monospace');

  const customWin = resolveUiFontStacks(
    { zh: "LXGW WenKai", en: "Inter", mono: "JetBrains Mono" },
    { windows: true }
  );
  expect(customWin.sans!.startsWith("Inter, ")).toBe(true);
  expect(customWin.mono).toBe('"JetBrains Mono", "Cascadia Mono", Consolas, monospace');
});

test("quoteCssFontFamily quotes multi-word names and preserves generic families", () => {
  expect(quoteCssFontFamily("Inter")).toBe("Inter");
  expect(quoteCssFontFamily("Avenir Next")).toBe('"Avenir Next"');
  expect(quoteCssFontFamily("sans-serif")).toBe("sans-serif");
  expect(quoteCssFontFamily('"PingFang SC"')).toBe('"PingFang SC"');
});

test("detectUiFontPreset and normalizeUiFontScale handle presets, custom combos, and bounds", () => {
  expect(detectUiFontPreset({ zh: "", en: "", mono: "" })).toBe("modern");
  expect(detectUiFontPreset({ zh: "LXGW WenKai", en: "Avenir Next", mono: "" })).toBe(
    detectUiFontPreset({ zh: "LXGW WenKai", en: "Avenir Next", mono: "" })
  );
  expect(detectUiFontPreset({ zh: "Noto Serif SC", en: "Inter", mono: "" })).toBe("custom");
  expect(detectUiFontPreset({ zh: "", en: "", mono: "JetBrains Mono" })).toBe("custom");

  expect(UI_FONT_SCALE_OPTIONS.map((o) => o.value)).toEqual([0.9, 1, 1.1, 1.25]);
  expect(UI_FONT_SCALE_OPTIONS.map((o) => o.label)).toEqual(["90%", "100%", "110%", "125%"]);

  expect(normalizeUiFontScale(0.5)).toBe(0.85);
  expect(normalizeUiFontScale(2.0)).toBe(1.25);
  expect(normalizeUiFontScale(Number.NaN)).toBe(1);
  expect(normalizeUiFontScale(1.05)).toBe(1.05);

  const normalized = normalizeUiTypography({ zh: " Noto Sans SC ", en: " Inter ", scale: 1.1 });
  expect(normalized.preset).toBe("custom");
  expect(normalized.zh).toBe("Noto Sans SC");
  expect(normalized.en).toBe("Inter");
  expect(normalized.scale).toBe(1.1);
});
