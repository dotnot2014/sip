/**
 * [INPUT]: desktopPlatform 识别系统平台；fonts.ts 提供内嵌/按需/已导入字体解析。不依赖 tokens.ts 以避免循环引用。
 * [OUTPUT]: 导出 WINDOWS_UI_FONT_SANS/MONO、UI_FONT_PRESETS（现代精密/人文书房）、UI_ZH/EN/MONO_FONT_OPTIONS、UI_FONT_SCALE_OPTIONS、DEFAULT_UI_TYPOGRAPHY、normalizeUiFontScale、detectUiFontPreset、normalizeUiTypography、quoteCssFontFamily、resolveUiFontEntry 与 resolveUiFontStacks。
 * [POS]: 全局界面字体与中英混排栈单一事实源，供 tokens.ts、appStore.ts 与 SettingsUiFontCard.tsx 共用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { SipUiFontPresetId } from "../types";
import { isWindowsPlatform } from "./desktopPlatform";
import { resolveFontFamily } from "./fonts";

export type { SipUiFontPresetId };

const isWindows = isWindowsPlatform();

/** Crisp ClearType-hinted UI font stacks on Windows (prevents Segoe UI -> SimSun CJK fallback). */
export const WINDOWS_UI_FONT_SANS =
  '"Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
export const WINDOWS_UI_FONT_MONO =
  '"Cascadia Mono", "Consolas", "Microsoft YaHei UI", monospace';

export interface SipUiTypography {
  preset: SipUiFontPresetId;
  zh: string;
  en: string;
  mono: string;
  scale: number;
}

export interface UiFontPresetDef {
  id: "modern" | "editorial";
  name: string;
  subtitle: string;
  description: string;
  isDefault?: boolean;
  zh: string;
  en: string;
  mono: string;
}

export const UI_FONT_SCALE_OPTIONS = [
  { value: 0.9, label: "90%" },
  { value: 1, label: "100%" },
  { value: 1.1, label: "110%" },
  { value: 1.25, label: "125%" },
] as const;

export const UI_FONT_PRESETS: readonly UiFontPresetDef[] = [
  {
    id: "modern",
    name: "现代精密",
    subtitle: isWindows ? "Segoe UI · 微软雅黑" : "SF Pro · 苹方",
    description: "原生高清晰无衬线混排，结构紧凑利落",
    isDefault: true,
    zh: "",
    en: "",
    mono: "",
  },
  {
    id: "editorial",
    name: "人文书房",
    subtitle: isWindows ? "Segoe UI · 霞鹜文楷" : "Avenir Next · 霞鹜文楷",
    description: "几何拉丁无衬线配霞鹜文楷，全界面温润书卷感",
    zh: "LXGW WenKai",
    en: isWindows ? "Segoe UI" : "Avenir Next",
    mono: "",
  },
] as const;

export const UI_ZH_FONT_OPTIONS = [
  { id: "", label: isWindows ? "微软雅黑 (系统)" : "苹方 (系统)" },
  { id: "LXGW WenKai", label: "霞鹜文楷" },
  { id: "Noto Sans SC", label: "思源黑体" },
  { id: "Noto Serif SC", label: "思源宋体" },
  { id: "Zhuque Fangsong", label: "朱雀仿宋" },
] as const;

export const UI_EN_FONT_OPTIONS = [
  { id: "", label: isWindows ? "Segoe UI (系统)" : "SF Pro (系统)" },
  { id: "Inter", label: "Inter" },
  { id: "Avenir Next", label: "Avenir Next" },
  { id: "Helvetica Neue", label: "Helvetica Neue" },
  { id: "Charter", label: "Charter" },
  { id: "Georgia", label: "Georgia" },
] as const;

export const UI_MONO_FONT_OPTIONS = [
  { id: "", label: isWindows ? "Cascadia (系统)" : "SF Mono (系统)" },
  { id: "JetBrains Mono", label: "JetBrains Mono" },
  { id: "Menlo", label: "Menlo" },
  { id: isWindows ? "Consolas" : "SF Mono", label: isWindows ? "Consolas" : "SF Mono" },
] as const;

export const DEFAULT_UI_TYPOGRAPHY: SipUiTypography = {
  preset: "modern",
  zh: "",
  en: "",
  mono: "",
  scale: 1,
};

export function normalizeUiFontScale(scale?: number | null): number {
  if (typeof scale !== "number" || !Number.isFinite(scale)) return 1;
  return Math.round(Math.max(0.85, Math.min(1.25, scale)) * 100) / 100;
}

export function detectUiFontPreset(
  typo: Pick<SipUiTypography, "zh" | "en" | "mono">
): SipUiFontPresetId {
  const zh = (typo.zh || "").trim();
  const en = (typo.en || "").trim();
  const mono = (typo.mono || "").trim();
  for (const preset of UI_FONT_PRESETS) {
    if (preset.zh === zh && preset.en === en && preset.mono === mono) {
      return preset.id;
    }
  }
  return "custom";
}

export function normalizeUiTypography(
  input?: Partial<SipUiTypography> | null
): SipUiTypography {
  const zh = (input?.zh ?? "").trim();
  const en = (input?.en ?? "").trim();
  const mono = (input?.mono ?? "").trim();
  const scale = normalizeUiFontScale(input?.scale);
  return {
    preset: detectUiFontPreset({ zh, en, mono }),
    zh,
    en,
    mono,
    scale,
  };
}

const GENERIC_FAMILIES = new Set([
  "sans-serif",
  "serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "-apple-system",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
]);

export function quoteCssFontFamily(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "";
  if (
    GENERIC_FAMILIES.has(trimmed.toLowerCase()) ||
    trimmed.includes(",") ||
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed;
  }
  if (/\s/.test(trimmed)) {
    return `"${trimmed.replace(/"/g, '\\"')}"`;
  }
  return trimmed;
}

export function resolveUiFontEntry(id: string): string {
  const trimmed = (id || "").trim();
  if (!trimmed) return "";
  if (
    trimmed === "LXGW WenKai" ||
    trimmed === "Noto Sans SC" ||
    trimmed === "Noto Serif SC" ||
    trimmed === "Zhuque Fangsong"
  ) {
    return resolveFontFamily(trimmed);
  }
  const resolved = resolveFontFamily(trimmed);
  return resolved && resolved !== "system" ? resolved : trimmed;
}

function dedupStack(parts: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of parts) {
    const part = raw.trim();
    if (!part) continue;
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(part);
  }
  return out;
}

/**
 * Builds CSS font-family stacks with Latin strictly preceding CJK so digits and English
 * render in the chosen Latin typeface while Chinese glyphs fall through cleanly without
 * `-apple-system` hijacking CJK into PingFang SC.
 */
export function resolveUiFontStacks(
  typo: Pick<SipUiTypography, "zh" | "en" | "mono">,
  opts?: { windows?: boolean }
): { sans?: string; mono?: string } {
  const windows = opts?.windows ?? isWindows;
  const zhId = (typo.zh || "").trim();
  const enId = (typo.en || "").trim();
  const monoId = (typo.mono || "").trim();

  const cjkFallback = windows
    ? ['"Microsoft YaHei UI"', '"Microsoft YaHei"']
    : ['"PingFang SC"'];
  const monoFallback = windows
    ? ['"Cascadia Mono"', "Consolas"]
    : ["Menlo"];

  let sans: string | undefined;
  if (!enId && !zhId) {
    sans = windows ? WINDOWS_UI_FONT_SANS : undefined;
  } else {
    const parts: string[] = [];
    if (enId) {
      parts.push(quoteCssFontFamily(resolveUiFontEntry(enId)));
    }
    if (zhId) {
      parts.push(quoteCssFontFamily(resolveUiFontEntry(zhId)));
    }
    parts.push(...cjkFallback, "sans-serif");
    sans = dedupStack(parts).join(", ");
  }

  let mono: string | undefined;
  if (!monoId) {
    mono = windows ? WINDOWS_UI_FONT_MONO : undefined;
  } else {
    mono = dedupStack([
      quoteCssFontFamily(resolveUiFontEntry(monoId)),
      ...monoFallback,
      "monospace",
    ]).join(", ");
  }

  return { sans, mono };
}
