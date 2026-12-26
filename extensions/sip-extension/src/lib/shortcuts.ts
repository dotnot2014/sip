/**
 * [INPUT]: KeyboardEvent 或用户保存的 customShortcuts 字典。
 * [OUTPUT]: 规范化、录制解析、冲突检测、匹配与跨平台格式化工具（以 KeyboardEvent.code 为主避免 macOS Option 死键问题）。
 * [POS]: 设置页快捷键录制器、内容脚本全局/页内快捷键与弹窗徽标共用的单一数据源。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ShortcutActionId } from "./types.ts";

export const SHORTCUT_ACTIONS: readonly ShortcutActionId[] = [
  "toggle-bilingual",
  "ask-selection",
  "open-companion",
  "clip-page",
  "selection-translate",
  "open-spotlight",
];

export type { ShortcutActionId };

export const DEFAULT_SHORTCUTS: Record<ShortcutActionId, string> = {
  "toggle-bilingual": "Alt+Shift+KeyT",
  "ask-selection": "Alt+Shift+KeyQ",
  "open-companion": "Alt+Shift+KeyB",
  "clip-page": "Alt+Shift+KeyS",
  "selection-translate": "Alt+Enter",
  "open-spotlight": "Mod+Shift+KeyK",
};

const MODIFIER_CODES = new Set([
  "ShiftLeft",
  "ShiftRight",
  "AltLeft",
  "AltRight",
  "ControlLeft",
  "ControlRight",
  "MetaLeft",
  "MetaRight",
]);

const MOD_ORDER = ["Mod", "Ctrl", "Alt", "Shift"] as const;
type ModName = (typeof MOD_ORDER)[number];

const SUPPORTED_KEYS = new Set([
  "Enter",
  "Space",
  "Minus",
  "Equal",
  "BracketLeft",
  "BracketRight",
  "Backslash",
  "Semicolon",
  "Quote",
  "Comma",
  "Period",
  "Slash",
  "Backquote",
]);

function isSupportedKeyCode(code: string): boolean {
  if (/^Key[A-Z]$/.test(code)) return true;
  if (/^Digit[0-9]$/.test(code)) return true;
  if (/^F(?:[1-9]|1[0-2])$/.test(code)) return true;
  return SUPPORTED_KEYS.has(code);
}

function isFunctionKeyCode(code: string): boolean {
  return /^F(?:[1-9]|1[0-2])$/.test(code);
}

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const plat = String(navigator.platform ?? "");
  const ua = String(navigator.userAgent ?? "");
  return /mac|iphone|ipad|ipod/i.test(plat || ua);
}

interface ParsedShortcut {
  mods: Set<ModName>;
  code: string;
}

function parseCanonicalShortcut(raw: string): ParsedShortcut | null {
  const clean = String(raw ?? "").trim();
  if (!clean) return null;
  const parts = clean.split("+").filter(Boolean);
  if (parts.length === 0) return null;
  const code = parts[parts.length - 1];
  if (!isSupportedKeyCode(code)) return null;
  const mods = new Set<ModName>();
  for (let i = 0; i < parts.length - 1; i += 1) {
    const p = parts[i];
    if ((MOD_ORDER as readonly string[]).includes(p)) {
      mods.add(p as ModName);
    } else {
      return null;
    }
  }
  const hasPrimaryMod = mods.has("Mod") || mods.has("Ctrl") || mods.has("Alt");
  if (!hasPrimaryMod && !isFunctionKeyCode(code)) return null;
  return { mods, code };
}

function serializeShortcut(mods: Set<ModName>, code: string): string {
  const ordered = MOD_ORDER.filter((m) => mods.has(m));
  return [...ordered, code].join("+");
}

export function isValidCanonicalShortcut(raw: string): boolean {
  const parsed = parseCanonicalShortcut(raw);
  if (!parsed) return false;
  return serializeShortcut(parsed.mods, parsed.code) === raw.trim();
}

export function normalizeCustomShortcuts(raw: unknown): Partial<Record<ShortcutActionId, string>> {
  if (!raw || typeof raw !== "object") return {};
  const src = raw as Record<string, unknown>;
  const out: Partial<Record<ShortcutActionId, string>> = {};
  for (const id of SHORTCUT_ACTIONS) {
    if (!(id in src)) continue;
    const val = src[id];
    if (typeof val !== "string") continue;
    const trimmed = val.trim();
    if (trimmed === "") {
      out[id] = "";
      continue;
    }
    const parsed = parseCanonicalShortcut(trimmed);
    if (!parsed) continue;
    const canonical = serializeShortcut(parsed.mods, parsed.code);
    if (canonical !== DEFAULT_SHORTCUTS[id]) {
      out[id] = canonical;
    }
  }
  return out;
}

export function resolveEffectiveShortcuts(
  custom?: Partial<Record<ShortcutActionId, string>>,
): Record<ShortcutActionId, string> {
  const norm = normalizeCustomShortcuts(custom);
  const out = { ...DEFAULT_SHORTCUTS };
  for (const id of SHORTCUT_ACTIONS) {
    if (id in norm && norm[id] !== undefined) {
      out[id] = norm[id]!;
    }
  }
  return out;
}

export function hasCustomShortcuts(custom?: Partial<Record<ShortcutActionId, string>>): boolean {
  const norm = normalizeCustomShortcuts(custom);
  return SHORTCUT_ACTIONS.some((id) => id in norm && norm[id] !== DEFAULT_SHORTCUTS[id]);
}

type KeyEventLike = Pick<KeyboardEvent, "code" | "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

function keyToCodeFallback(key: string): string {
  if (!key) return "";
  if (key === "Enter") return "Enter";
  if (key === " ") return "Space";
  if (/^[a-zA-Z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  if (/^F(?:[1-9]|1[0-2])$/i.test(key)) return key.toUpperCase();
  const map: Record<string, string> = {
    "-": "Minus",
    "=": "Equal",
    "[": "BracketLeft",
    "]": "BracketRight",
    "\\": "Backslash",
    ";": "Semicolon",
    "'": "Quote",
    ",": "Comma",
    ".": "Period",
    "/": "Slash",
    "`": "Backquote",
  };
  return map[key] ?? "";
}

export function shortcutFromKeyboardEvent(
  ev: KeyEventLike,
  isMac = isMacPlatform(),
): { ok: true; shortcut: string } | { ok: false; ignore?: boolean; error?: string } {
  const rawCode = ev.code || "";
  if (MODIFIER_CODES.has(rawCode) || ["Shift", "Alt", "Control", "Meta"].includes(ev.key)) {
    return { ok: false, ignore: true };
  }
  const code = isSupportedKeyCode(rawCode) ? rawCode : keyToCodeFallback(ev.key);
  if (!code || !isSupportedKeyCode(code)) {
    return { ok: false, error: "暂不支持该按键，请改用字母、数字、方向标点或 F1–F12" };
  }
  const mods = new Set<ModName>();
  if (isMac) {
    if (ev.metaKey) mods.add("Mod");
    if (ev.ctrlKey) mods.add("Ctrl");
  } else {
    if (ev.ctrlKey) mods.add("Mod");
    if (ev.metaKey) mods.add("Ctrl");
  }
  if (ev.altKey) mods.add("Alt");
  if (ev.shiftKey) mods.add("Shift");

  const hasPrimaryMod = mods.has("Mod") || mods.has("Ctrl") || mods.has("Alt");
  if (!hasPrimaryMod && !isFunctionKeyCode(code)) {
    return { ok: false, error: "请搭配 ⌘ / Ctrl / Option 等修饰键使用" };
  }
  return { ok: true, shortcut: serializeShortcut(mods, code) };
}

export function findShortcutConflict(
  action: ShortcutActionId,
  candidate: string,
  custom?: Partial<Record<ShortcutActionId, string>>,
): ShortcutActionId | null {
  if (!candidate) return null;
  const eff = resolveEffectiveShortcuts(custom);
  for (const id of SHORTCUT_ACTIONS) {
    if (id === action) continue;
    if (eff[id] && eff[id] === candidate) return id;
  }
  return null;
}

function keyMatchesCodeFallback(key: string, code: string): boolean {
  if (!key) return false;
  if (code === "Enter") return key === "Enter";
  if (code === "Space") return key === " " || key === "Spacebar";
  if (/^Key[A-Z]$/.test(code)) return key.toLowerCase() === code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return key === code.slice(5);
  if (isFunctionKeyCode(code)) return key.toUpperCase() === code;
  const reverseMap: Record<string, string> = {
    Minus: "-",
    Equal: "=",
    BracketLeft: "[",
    BracketRight: "]",
    Backslash: "\\",
    Semicolon: ";",
    Quote: "'",
    Comma: ",",
    Period: ".",
    Slash: "/",
    Backquote: "`",
  };
  return reverseMap[code] === key;
}

export function matchesShortcut(
  ev: KeyEventLike,
  shortcut: string,
  isMac = isMacPlatform(),
): boolean {
  if (!shortcut) return false;
  const parsed = parseCanonicalShortcut(shortcut);
  if (!parsed) return false;
  const expectMod = parsed.mods.has("Mod");
  const expectCtrl = parsed.mods.has("Ctrl");
  const expectAlt = parsed.mods.has("Alt");
  const expectShift = parsed.mods.has("Shift");

  if (isMac) {
    if (Boolean(ev.metaKey) !== expectMod) return false;
    if (Boolean(ev.ctrlKey) !== expectCtrl) return false;
  } else {
    if (Boolean(ev.ctrlKey) !== expectMod) return false;
    if (Boolean(ev.metaKey) !== expectCtrl) return false;
  }
  if (Boolean(ev.altKey) !== expectAlt) return false;
  if (Boolean(ev.shiftKey) !== expectShift) return false;

  if (ev.code) return ev.code === parsed.code;
  return keyMatchesCodeFallback(ev.key, parsed.code);
}

function keyLabel(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  const map: Record<string, string> = {
    Enter: "Enter",
    Space: "Space",
    Minus: "-",
    Equal: "=",
    BracketLeft: "[",
    BracketRight: "]",
    Backslash: "\\",
    Semicolon: ";",
    Quote: "'",
    Comma: ",",
    Period: ".",
    Slash: "/",
    Backquote: "`",
  };
  return map[code] ?? code;
}

export function formatShortcut(shortcut: string, isMac = isMacPlatform()): string {
  if (!shortcut) return "";
  const parsed = parseCanonicalShortcut(shortcut);
  if (!parsed) return shortcut;
  const k = keyLabel(parsed.code);
  if (isMac) {
    let prefix = "";
    if (parsed.mods.has("Ctrl")) prefix += "⌃";
    if (parsed.mods.has("Alt")) prefix += "⌥";
    if (parsed.mods.has("Mod")) prefix += "⌘";
    if (parsed.mods.has("Shift")) prefix += "⇧";
    const needsSpace = k.length > 1;
    return `${prefix}${needsSpace ? " " : ""}${k}`;
  }
  const parts: string[] = [];
  if (parsed.mods.has("Mod")) parts.push("Ctrl");
  if (parsed.mods.has("Ctrl")) parts.push("Meta");
  if (parsed.mods.has("Alt")) parts.push("Alt");
  if (parsed.mods.has("Shift")) parts.push("Shift");
  parts.push(k);
  return parts.join("+");
}

export const SHORTCUT_KEY_CHOICES: ReadonlyArray<{ code: string; label: string }> = [
  ...Array.from({ length: 26 }, (_, i) => {
    const ch = String.fromCharCode(65 + i);
    return { code: `Key${ch}`, label: ch };
  }),
  ...Array.from({ length: 10 }, (_, i) => ({ code: `Digit${i}`, label: String(i) })),
  { code: "Enter", label: "Enter" },
  { code: "Space", label: "Space" },
  ...Array.from({ length: 12 }, (_, i) => ({ code: `F${i + 1}`, label: `F${i + 1}` })),
  { code: "Minus", label: "-" },
  { code: "Equal", label: "=" },
  { code: "BracketLeft", label: "[" },
  { code: "BracketRight", label: "]" },
  { code: "Backslash", label: "\\" },
  { code: "Semicolon", label: ";" },
  { code: "Quote", label: "'" },
  { code: "Comma", label: "," },
  { code: "Period", label: "." },
  { code: "Slash", label: "/" },
  { code: "Backquote", label: "`" },
];

export function formatModifiersPreview(
  ev: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  isMac = isMacPlatform(),
): string {
  if (isMac) {
    let prefix = "";
    if (ev.ctrlKey) prefix += "⌃";
    if (ev.altKey) prefix += "⌥";
    if (ev.metaKey) prefix += "⌘";
    if (ev.shiftKey) prefix += "⇧";
    return prefix ? `${prefix} + …` : "";
  }
  const parts: string[] = [];
  if (ev.ctrlKey) parts.push("Ctrl");
  if (ev.metaKey) parts.push("Meta");
  if (ev.altKey) parts.push("Alt");
  if (ev.shiftKey) parts.push("Shift");
  return parts.length ? `${parts.join("+")}+…` : "";
}

function tokenToKeyCode(token: string): string {
  const clean = token.trim();
  if (!clean) return "";
  if (isSupportedKeyCode(clean)) return clean;
  if (/^space(?:bar)?$/i.test(clean)) return "Space";
  if (/^enter$/i.test(clean) || /^return$/i.test(clean)) return "Enter";
  if (/^[a-z]$/i.test(clean)) return `Key${clean.toUpperCase()}`;
  if (/^[0-9]$/.test(clean)) return `Digit${clean}`;
  if (/^F(?:[1-9]|1[0-2])$/i.test(clean)) return clean.toUpperCase();
  const named: Record<string, string> = {
    comma: "Comma",
    period: "Period",
    minus: "Minus",
    equal: "Equal",
    slash: "Slash",
    backslash: "Backslash",
    semicolon: "Semicolon",
    quote: "Quote",
    bracketleft: "BracketLeft",
    bracketright: "BracketRight",
    backquote: "Backquote",
  };
  return named[clean.toLowerCase()] ?? keyToCodeFallback(clean);
}

export function parseCommandShortcut(raw: string, isMac = isMacPlatform()): string | null {
  const clean = String(raw ?? "").trim();
  if (!clean) return null;
  const mods = new Set<ModName>();
  let keyToken = "";

  // macOS chrome.commands.getAll() glyph format: e.g. "⌥⇧T", "⌘⇧K", "⌥ Enter", "⌥ Space"
  if (/^[⌃⌥⌘⇧]/.test(clean) && !clean.includes("+")) {
    let idx = 0;
    while (idx < clean.length) {
      const ch = clean[idx];
      if (ch === "⌘") mods.add("Mod");
      else if (ch === "⌃") mods.add("Ctrl");
      else if (ch === "⌥") mods.add("Alt");
      else if (ch === "⇧") mods.add("Shift");
      else if (ch === " ") {
        idx += 1;
        continue;
      } else {
        break;
      }
      idx += 1;
    }
    keyToken = clean.slice(idx).trim();
  } else {
    const parts = clean.split("+").map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) return null;
    keyToken = parts[parts.length - 1];
    for (let i = 0; i < parts.length - 1; i += 1) {
      const low = parts[i].toLowerCase();
      if (low === "command" || low === "cmd" || low === "meta") {
        mods.add(isMac ? "Mod" : "Ctrl");
      } else if (low === "ctrl" || low === "control") {
        mods.add(isMac ? "Ctrl" : "Mod");
      } else if (low === "macctrl") {
        mods.add("Ctrl");
      } else if (low === "alt" || low === "option") {
        mods.add("Alt");
      } else if (low === "shift") {
        mods.add("Shift");
      } else if (low === "mod") {
        mods.add("Mod");
      } else {
        return null;
      }
    }
  }

  const code = tokenToKeyCode(keyToken);
  if (!code || !isSupportedKeyCode(code)) return null;
  const canonical = serializeShortcut(mods, code);
  const parsed = parseCanonicalShortcut(canonical);
  return parsed ? serializeShortcut(parsed.mods, parsed.code) : null;
}

export function decomposeShortcut(
  shortcut: string,
): { mod: boolean; ctrl: boolean; alt: boolean; shift: boolean; code: string } | null {
  const parsed = parseCanonicalShortcut(shortcut);
  if (!parsed) return null;
  return {
    mod: parsed.mods.has("Mod"),
    ctrl: parsed.mods.has("Ctrl"),
    alt: parsed.mods.has("Alt"),
    shift: parsed.mods.has("Shift"),
    code: parsed.code,
  };
}

export function buildCanonicalShortcut(
  mods: { mod?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean },
  code: string,
): { ok: true; shortcut: string } | { ok: false; error: string } {
  const cleanCode = String(code ?? "").trim();
  if (!isSupportedKeyCode(cleanCode)) {
    return { ok: false, error: "暂不支持该按键" };
  }
  const set = new Set<ModName>();
  if (mods.mod) set.add("Mod");
  if (mods.ctrl) set.add("Ctrl");
  if (mods.alt) set.add("Alt");
  if (mods.shift) set.add("Shift");
  const hasPrimaryMod = set.has("Mod") || set.has("Ctrl") || set.has("Alt");
  if (!hasPrimaryMod && !isFunctionKeyCode(cleanCode)) {
    return { ok: false, error: "请至少勾选一个修饰键（⌘ / Ctrl / Option）" };
  }
  return { ok: true, shortcut: serializeShortcut(set, cleanCode) };
}
