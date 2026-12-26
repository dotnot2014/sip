/**
 * [INPUT]: 页面语言采样文本、HTML lang 属性及当前标签页状态。
 * [OUTPUT]: 识别页面中/外文倾向，推导方案 1 弹窗场景并提供统一的人话文案映射。
 * [POS]: 工具栏弹窗与内容脚本共用的纯逻辑层，零 DOM 依赖，便于 Node 单元测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { BilingualStyle, TranslateEngine, TranslatePersona } from "./types.ts";

export type PageLang = "zh" | "non-zh";

export type PopupScene = "disabled" | "pdf" | "video" | "zh-article" | "foreign-article";

export interface PopupSceneInput {
  isDisabled: boolean;
  hasPdf: boolean;
  connected: boolean;
  isVideo: boolean;
  pageLang: PageLang;
}

export function classifyPageLanguage(sampleText: string, docLang?: string): PageLang {
  const sample = (sampleText || "").slice(0, 1200);
  const han = (sample.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latin = (sample.match(/[A-Za-z]/g) ?? []).length;
  if (han >= 18 && han / Math.max(1, han + latin * 0.45) >= 0.35) {
    return "zh";
  }
  if (han + latin < 12) {
    return /^zh\b/i.test((docLang || "").trim()) ? "zh" : "non-zh";
  }
  return "non-zh";
}

export function resolvePopupScene(input: PopupSceneInput): PopupScene {
  if (input.isDisabled) return "disabled";
  if (input.hasPdf && input.connected) return "pdf";
  if (input.isVideo) return "video";
  if (input.pageLang === "zh") return "zh-article";
  return "foreign-article";
}

export const ENGINE_LABELS: Record<TranslateEngine, string> = {
  auto: "智能翻译",
  ai: "AI 精译",
  google: "Google",
  microsoft: "微软",
  bilibili: "B站",
};

export const STYLE_LABELS: Record<BilingualStyle, string> = {
  subtle: "柔和",
  tint: "淡底",
  underline: "下划线",
  blur: "模糊背诵",
};

export const PERSONA_LABELS: Record<TranslatePersona, string> = {
  standard: "标准",
  tech: "技术",
  academic: "学术",
  qiaomu: "乔木",
};
