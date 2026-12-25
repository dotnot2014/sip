/**
 * [INPUT]: 翻译文本、目标语言和 Google 译文或词典响应。
 * [OUTPUT]: 提供独立批量翻译、查词与响应解析。
 * [POS]: 独立传输模块。扩展的查词与翻译入口使用 Sip 回环桥接。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { LookupResponse } from "./types.ts";

export interface ParsedGtxResult {
  translation: string;
  dictMeaning?: string;
  ipa?: string;
}

export function parseGoogleGtxResponse(raw: unknown): ParsedGtxResult {
  if (!Array.isArray(raw)) {
    return { translation: "" };
  }
  const sentences = Array.isArray(raw[0]) ? raw[0] : [];
  let translation = "";
  let ipa: string | undefined;
  for (const row of sentences) {
    if (!Array.isArray(row)) continue;
    if (typeof row[0] === "string") {
      translation += row[0];
    }
    if (row[0] === null && typeof row[3] === "string" && row[3].trim()) {
      ipa = row[3].trim();
    }
  }
  const dictEntries = Array.isArray(raw[1]) ? raw[1] : [];
  const dictParts: string[] = [];
  for (const group of dictEntries.slice(0, 3)) {
    if (!Array.isArray(group)) continue;
    const pos = typeof group[0] === "string" ? group[0].trim() : "";
    const terms = Array.isArray(group[1])
      ? group[1].filter((t): t is string => typeof t === "string").slice(0, 3)
      : [];
    if (terms.length > 0) {
      dictParts.push(pos ? `${pos}. ${terms.join("，")}` : terms.join("，"));
    }
  }
  return {
    translation: translation.trim(),
    dictMeaning: dictParts.length > 0 ? dictParts.join("；") : undefined,
    ipa,
  };
}

function normalizeGtxTarget(targetLang: string): string {
  const clean = (targetLang || "zh-CN").trim();
  if (/^zh$/i.test(clean)) return "zh-CN";
  return clean;
}

async function fetchGtx(text: string, targetLang: string, includeDict: boolean): Promise<ParsedGtxResult> {
  const tl = normalizeGtxTarget(targetLang);
  const dt = includeDict ? "dt=t&dt=bd&dt=rm" : "dt=t";
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&${dt}&q=${encodeURIComponent(text)}`;
  const res = await fetch(url, { method: "GET" });
  if (!res.ok) {
    throw new Error(`独立翻译失败（HTTP ${res.status}）`);
  }
  const json = await res.json();
  return parseGoogleGtxResponse(json);
}

export async function standaloneTranslateBatch(
  texts: string[],
  targetLang = "zh-CN",
): Promise<{ ok: boolean; translations: string[]; engine: string }> {
  const capped = texts.slice(0, 24);
  const translations = new Array<string>(capped.length).fill("");
  const concurrency = 4;
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < capped.length) {
      const idx = cursor++;
      const t = (capped[idx] ?? "").trim();
      if (!t) continue;
      try {
        const parsed = await fetchGtx(t, targetLang, false);
        translations[idx] = parsed.translation;
      } catch {
        translations[idx] = "";
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, capped.length) }, () => worker()),
  );
  const anyOk = translations.some((s) => Boolean(s));
  return {
    ok: anyOk,
    translations,
    engine: "fallback-google",
  };
}

export async function standaloneLookup(
  text: string,
  targetLang = "zh-CN",
): Promise<LookupResponse> {
  const parsed = await fetchGtx(text.trim(), targetLang, true);
  return {
    ok: Boolean(parsed.translation || parsed.dictMeaning),
    fallback: true,
    mode: parsed.dictMeaning ? "lookup" : "translate",
    engine: "fallback-google",
    engineLabel: "独立翻译（Sip 未启动）",
    translation: parsed.translation,
    meaning: parsed.dictMeaning || parsed.translation,
    phonetic: parsed.ipa || "",
    original: text,
  };
}
