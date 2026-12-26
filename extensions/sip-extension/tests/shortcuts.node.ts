/**
 * [INPUT]: shortcuts 纯逻辑工具。
 * [OUTPUT]: 验证 macOS/Windows 快捷键录制解析（含 Option 死键保护）、匹配、冲突检测、格式化、规范化与默认恢复判定。
 * [POS]: 扩展自定义快捷键回归测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_KEY_CHOICES,
  buildCanonicalShortcut,
  decomposeShortcut,
  findShortcutConflict,
  formatModifiersPreview,
  formatShortcut,
  hasCustomShortcuts,
  matchesShortcut,
  normalizeCustomShortcuts,
  parseCommandShortcut,
  resolveEffectiveShortcuts,
  shortcutFromKeyboardEvent,
} from "../src/lib/shortcuts.ts";

const ev = (
  code: string,
  key: string,
  mods: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean } = {},
) => ({
  code,
  key,
  metaKey: Boolean(mods.metaKey),
  ctrlKey: Boolean(mods.ctrlKey),
  altKey: Boolean(mods.altKey),
  shiftKey: Boolean(mods.shiftKey),
});

test("shortcutFromKeyboardEvent 处理 macOS 与 Windows/Linux 修饰键、Option 死键与校验", () => {
  // macOS: Meta -> Mod
  assert.deepEqual(shortcutFromKeyboardEvent(ev("KeyK", "k", { metaKey: true, shiftKey: true }), true), {
    ok: true,
    shortcut: "Mod+Shift+KeyK",
  });
  // macOS Option+Shift+T produces dead/symbol char ˇ, must use code
  assert.deepEqual(shortcutFromKeyboardEvent(ev("KeyT", "ˇ", { altKey: true, shiftKey: true }), true), {
    ok: true,
    shortcut: "Alt+Shift+KeyT",
  });
  // Windows/Linux: Ctrl -> Mod
  assert.deepEqual(shortcutFromKeyboardEvent(ev("KeyK", "k", { ctrlKey: true, shiftKey: true }), false), {
    ok: true,
    shortcut: "Mod+Shift+KeyK",
  });
  // Pure modifier ignored
  assert.deepEqual(shortcutFromKeyboardEvent(ev("ShiftLeft", "Shift", { shiftKey: true }), true), {
    ok: false,
    ignore: true,
  });
  // Plain key or Shift-only rejected
  assert.equal(shortcutFromKeyboardEvent(ev("KeyA", "a"), true).ok, false);
  assert.equal(shortcutFromKeyboardEvent(ev("KeyA", "A", { shiftKey: true }), true).ok, false);
  // Function key accepted without modifier
  assert.deepEqual(shortcutFromKeyboardEvent(ev("F8", "F8"), true), {
    ok: true,
    shortcut: "F8",
  });
});

test("matchesShortcut 支持跨平台匹配、合成事件回退与禁用空串", () => {
  assert.equal(matchesShortcut(ev("KeyT", "ˇ", { altKey: true, shiftKey: true }), "Alt+Shift+KeyT", true), true);
  assert.equal(matchesShortcut(ev("KeyT", "t", { altKey: true }), "Alt+Shift+KeyT", true), false);
  assert.equal(matchesShortcut(ev("KeyK", "k", { metaKey: true, shiftKey: true }), "Mod+Shift+KeyK", true), true);
  assert.equal(matchesShortcut(ev("KeyK", "k", { ctrlKey: true, shiftKey: true }), "Mod+Shift+KeyK", false), true);
  // Missing code falls back to key
  assert.equal(matchesShortcut(ev("", "k", { metaKey: true, shiftKey: true }), "Mod+Shift+KeyK", true), true);
  assert.equal(matchesShortcut(ev("Enter", "Enter", { altKey: true }), "Alt+Enter", true), true);
  // Disabled shortcut never matches
  assert.equal(matchesShortcut(ev("KeyB", "b", { altKey: true, shiftKey: true }), "", true), false);
});

test("formatShortcut 按平台输出符号或可读文本", () => {
  assert.equal(formatShortcut("Alt+Shift+KeyT", true), "⌥⇧T");
  assert.equal(formatShortcut("Mod+Shift+KeyK", true), "⌘⇧K");
  assert.equal(formatShortcut("Alt+Enter", true), "⌥ Enter");
  assert.equal(formatShortcut("Alt+Shift+KeyT", false), "Alt+Shift+T");
  assert.equal(formatShortcut("Mod+Shift+KeyK", false), "Ctrl+Shift+K");
  assert.equal(formatShortcut("Alt+Enter", false), "Alt+Enter");
  assert.equal(formatShortcut("", true), "");
});

test("normalizeCustomShortcuts、resolveEffectiveShortcuts、冲突检测与恢复默认判定", () => {
  assert.equal(hasCustomShortcuts({}), false);
  assert.equal(hasCustomShortcuts({ "open-companion": DEFAULT_SHORTCUTS["open-companion"] }), false);

  const normalized = normalizeCustomShortcuts({
    "open-companion": "Mod+Shift+KeyB",
    "clip-page": "",
    "toggle-bilingual": "Alt+Shift+KeyT", // equals default, stripped
    "ask-selection": "PlainKey", // invalid, stripped
  });
  assert.deepEqual(normalized, {
    "open-companion": "Mod+Shift+KeyB",
    "clip-page": "",
  });
  assert.equal(hasCustomShortcuts(normalized), true);

  const eff = resolveEffectiveShortcuts(normalized);
  assert.equal(eff["open-companion"], "Mod+Shift+KeyB");
  assert.equal(eff["clip-page"], "");
  assert.equal(eff["toggle-bilingual"], DEFAULT_SHORTCUTS["toggle-bilingual"]);

  assert.equal(findShortcutConflict("ask-selection", "Alt+Shift+KeyT", normalized), "toggle-bilingual");
  assert.equal(findShortcutConflict("ask-selection", "Mod+Shift+KeyB", normalized), "open-companion");
  assert.equal(findShortcutConflict("open-companion", "Mod+Shift+KeyB", normalized), null);
  assert.equal(findShortcutConflict("ask-selection", "", normalized), null);
});

test("formatModifiersPreview 实时回显按住的修饰键", () => {
  assert.equal(formatModifiersPreview(ev("AltLeft", "Alt", { altKey: true }), true), "⌥ + …");
  assert.equal(
    formatModifiersPreview(ev("ShiftLeft", "Shift", { altKey: true, shiftKey: true }), true),
    "⌥⇧ + …",
  );
  assert.equal(
    formatModifiersPreview(ev("MetaLeft", "Meta", { metaKey: true, ctrlKey: true }), true),
    "⌃⌘ + …",
  );
  assert.equal(formatModifiersPreview(ev("KeyA", "a"), true), "");
  assert.equal(
    formatModifiersPreview(ev("ControlLeft", "Control", { ctrlKey: true, shiftKey: true }), false),
    "Ctrl+Shift+…",
  );
});

test("parseCommandShortcut 支持 macOS 符号与跨平台 + 格式", () => {
  assert.equal(parseCommandShortcut("⌥⇧T", true), "Alt+Shift+KeyT");
  assert.equal(parseCommandShortcut("⌘⇧K", true), "Mod+Shift+KeyK");
  assert.equal(parseCommandShortcut("⌃⌥S", true), "Ctrl+Alt+KeyS");
  assert.equal(parseCommandShortcut("⌥ Enter", true), "Alt+Enter");
  assert.equal(parseCommandShortcut("Alt+Shift+T", false), "Alt+Shift+KeyT");
  assert.equal(parseCommandShortcut("Ctrl+Shift+K", false), "Mod+Shift+KeyK");
  assert.equal(parseCommandShortcut("Command+Shift+K", true), "Mod+Shift+KeyK");
  assert.equal(parseCommandShortcut("MacCtrl+Shift+B", true), "Ctrl+Shift+KeyB");
  assert.equal(parseCommandShortcut("Option+Shift+Q", true), "Alt+Shift+KeyQ");
  assert.equal(parseCommandShortcut("", true), null);
  assert.equal(parseCommandShortcut("A", true), null);
});

test("decomposeShortcut、buildCanonicalShortcut 与死键/IME code 识别", () => {
  assert.deepEqual(decomposeShortcut("Mod+Shift+KeyK"), {
    mod: true,
    ctrl: false,
    alt: false,
    shift: true,
    code: "KeyK",
  });
  assert.equal(decomposeShortcut(""), null);

  assert.deepEqual(buildCanonicalShortcut({ alt: true, shift: true }, "KeyT"), {
    ok: true,
    shortcut: "Alt+Shift+KeyT",
  });
  assert.deepEqual(buildCanonicalShortcut({}, "F8"), {
    ok: true,
    shortcut: "F8",
  });
  assert.equal(buildCanonicalShortcut({ shift: true }, "KeyT").ok, false);
  assert.ok(SHORTCUT_KEY_CHOICES.some((c) => c.code === "KeyK" && c.label === "K"));

  // macOS Option dead-key or IME Process key still resolves via ev.code
  assert.deepEqual(shortcutFromKeyboardEvent(ev("KeyE", "Dead", { altKey: true }), true), {
    ok: true,
    shortcut: "Alt+KeyE",
  });
  assert.deepEqual(shortcutFromKeyboardEvent(ev("KeyT", "Process", { altKey: true, shiftKey: true }), true), {
    ok: true,
    shortcut: "Alt+Shift+KeyT",
  });
});
