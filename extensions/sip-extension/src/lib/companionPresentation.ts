/**
 * [INPUT]: companionReadingStyles 提供共享正文与排版控件样式。接收伴读面板显示的标题、原文、词汇和状态。
 * [OUTPUT]: 输入框按内容和可用高度伸缩。提供素白极简 + 橙色主提交按钮样式（零特异性 :where() 重置、无重复 Logo、无左竖线、无闪烁星星、Codex/Claude Code/Cindy 风格输入舱）、标题清洗、阅读与视频字幕向动态提示词、真实助理头像渲染、Sip 同款单词发音与常用线性 SVG 图标（含字幕 icon）。
 * [POS]: 伴读侧栏与网页抽屉的呈现层，并向 selectionPopover 提供共享英文 voice 筛选发音。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { READING_BODY_CSS, READING_CONTROLS_CSS } from "./companionReadingStyles.ts";
import { getBrowserRuntime, sendBgMessage } from "./storage.ts";
import type { AiCatalogPersona, AiCatalogResponse, VocabSpeakResponse } from "./types.ts";

export function escapeHtml(raw: string): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function cleanPageTitle(rawTitle: string, url?: string): string {
  const original = String(rawTitle ?? "").trim();
  if (!original) return url || "";
  let s = original
    // 去掉未读数角标，如 "(1) "
    .replace(/^\(\d+\+?\)\s*/, "")
    // 去掉 X / Twitter 常见前缀，如 "X 上的 向阳乔木："
    .replace(/^(?:X\s*上的|on\s+X\s*[:：]?)\s*/i, "")
    // 去掉尾部冗余平台名
    .replace(/\s*[/|—–-]\s*(?:X|Twitter)\s*$/i, "")
    .trim();
  if (!s) s = original;
  return s;
}

export function isLikelyEnglishText(text: string): boolean {
  const sample = String(text ?? "").slice(0, 4000);
  if (!sample.trim()) return false;
  const latin = (sample.match(/[A-Za-z]/g) ?? []).length;
  const cjk = (sample.match(/[\u4e00-\u9fff]/g) ?? []).length;
  if (latin < 40) return false;
  return latin > cjk * 2;
}

export interface ReadingPromptItem {
  id: string;
  icon: string;
  title: string;
  sub: string;
  prompt: string;
}

export function getReadingPrompts(opts: {
  textLength: number;
  hasAmbient: boolean;
  isEnglish: boolean;
  isVideo?: boolean;
  hasTranscript?: boolean;
}): ReadingPromptItem[] {
  if (opts.isVideo && opts.hasTranscript) {
    const fourth: ReadingPromptItem = opts.hasAmbient
      ? {
          id: "recall",
          icon: "zap",
          title: "对照 Sip 记忆",
          sub: "看看和旧笔记、播客的呼应",
          prompt: "结合我引用的 Sip 笔记、文章或播客记忆，说说当前视频补充、推进或反驳了什么。",
        }
      : opts.isEnglish
        ? {
            id: "video-expressions",
            icon: "languages",
            title: "拆解地道表达",
            sub: "挑出字幕高频词组与原句",
            prompt: "从视频字幕中挑出最值得学习的 5 个地道英文表达或句式，附上对应时间戳原句讲清用法。",
          }
        : {
            id: "video-quotes",
            icon: "bookmark",
            title: "提炼金句清单",
            sub: "挑出值得摘录的原话与时间点",
            prompt: "从视频字幕中提炼 3–5 句最值得摘录的核心原话或判断，并标注对应时间戳。",
          };
    return [
      {
        id: "video-summary",
        icon: "fileText",
        title: "按时间点总结",
        sub: "提炼主线结论与关键时间戳",
        prompt: "请基于视频字幕，用通俗精炼的中文按时间点 [MM:SS] 总结核心结论、关键论据和最值得记住的细节。",
      },
      {
        id: "video-explain",
        icon: "bookOpen",
        title: "大白话讲透",
        sub: "拆解视频术语、案例与逻辑",
        prompt: "把视频里最容易误解的概念、术语或论证逻辑，结合字幕里的具体例子用大白话讲清楚。",
      },
      {
        id: "video-counter",
        icon: "help",
        title: "反方与盲区",
        sub: "挑出隐含前提、局限与另一面",
        prompt: "结合字幕内容，讲者有哪些隐含假设、视角局限或容易被忽略的反方观点？",
      },
      fourth,
    ];
  }
  const isShort = opts.textLength > 0 && opts.textLength < 300;
  const first: ReadingPromptItem = isShort
    ? {
        id: "context",
        icon: "fileText",
        title: "补充背景脉络",
        sub: "拆解前因后果与隐含信息",
        prompt: "这段内容很简短，请用通俗精炼的中文帮我补充背景脉络、隐含信息与最值得留意的判断。",
      }
    : {
        id: "summary",
        icon: "fileText",
        title: "总结核心",
        sub: "3 句话看懂结论与关键论据",
        prompt: "用通俗精炼的中文 3 句话总结本页的核心结论、关键论据和最值得记住的细节。",
      };
  const second: ReadingPromptItem = {
    id: "explain",
    icon: "bookOpen",
    title: "大白话讲透",
    sub: "拆解难懂概念、术语与背景",
    prompt: "把本页里最容易误解的概念、术语或论证逻辑，用大白话逐个拆解清楚。",
  };
  const third: ReadingPromptItem = {
    id: "counter",
    icon: "help",
    title: "反方与盲区",
    sub: "挑出隐含前提、局限与另一面",
    prompt: "这篇内容有哪些隐含假设、样本局限或容易被忽略的反方视角？",
  };
  const fourth: ReadingPromptItem = opts.hasAmbient
    ? {
        id: "recall",
        icon: "zap",
        title: "对照 Sip 记忆",
        sub: "看看和旧笔记、播客的呼应",
        prompt: "结合我引用的 Sip 笔记、文章或播客记忆，说说当前网页补充、推进或反驳了什么。",
      }
    : opts.isEnglish
      ? {
          id: "expressions",
          icon: "languages",
          title: "拆解地道表达",
          sub: "挑出高质感英文词组与用法",
          prompt: "挑出本页最值得学习的 5 个地道英文表达或句式，结合原句讲清用法和中文对应。",
        }
      : {
          id: "highlights",
          icon: "bookmark",
          title: "提炼值得记的重点",
          sub: "整理成可直接存笔记的要点",
          prompt: "把本页最值得长期留存的 3–5 条要点精炼出来，方便我直接存入 Sip 笔记。",
        };
  return [first, second, third, fourth];
}

export function formatEffortShort(effort: string): string {
  switch ((effort || "").toLowerCase()) {
    case "low":
    case "minimal":
      return "低";
    case "medium":
    case "med":
      return "中";
    case "high":
      return "高";
    case "xhigh":
    case "max":
      return "极高";
    default:
      return effort;
  }
}

export function kindBadge(kind: string): string {
  switch (kind) {
    case "article":
    case "rss":
      return "文章";
    case "book":
    case "ebook":
    case "weread":
      return "电子书";
    case "episode":
    case "media":
    case "podcast":
      return "播客";
    case "highlight":
      return "划线";
    case "obsidian":
    case "doc_note":
      return "笔记";
    case "youtube":
      return "YouTube";
    default:
      return "资料";
  }
}

export function modalityBucket(kind: string): "note" | "article" | "podcast" {
  switch ((kind || "").toLowerCase()) {
    case "episode":
    case "media":
    case "podcast":
    case "video":
    case "youtube":
    case "bilibili":
      return "podcast";
    case "highlight":
    case "obsidian":
    case "doc_note":
    case "clip":
      return "note";
    default:
      return "article";
  }
}

export function findSentenceForWord(text: string, word: string): string {
  const clean = text.replace(/\s+/g, " ");
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`[^.!?。！？\\n]{0,120}\\b${escaped}\\b[^.!?。！？\\n]{0,120}[.!?]?`, "i").exec(
    clean,
  );
  return m ? m[0].trim() : word;
}

export interface CompanionPersonaItem {
  id: string;
  name: string;
  initial: string;
  avatar?: string;
  tag: string;
  prompt: string;
  isCustom?: boolean;
}

// 与 Sip 桌面端 learning_assistant.rs PRESETS 保持 100% 一致：默认仅 3 位核心助理
export const COMPANION_PERSONAS: readonly CompanionPersonaItem[] = [
  {
    id: "shiba-editor",
    name: "柴主编",
    initial: "柴",
    avatar: "preset:shiba-editor",
    tag: "犀利精炼 · 先给结论",
    prompt: "说话克制、清醒、偶尔一针见血，帮用户砍掉废话和水分，直接说哪里值得看、哪里可以跳过。",
  },
  {
    id: "cat-scholar",
    name: "橘博士",
    initial: "橘",
    avatar: "preset:cat-scholar",
    tag: "温和严谨 · 串联笔记",
    prompt: "说话温润严谨、善于联想对比，尤其擅长把用户当前的问题和他过去的划线、书籍、笔记连接起来。",
  },
  {
    id: "capybara-zen",
    name: "卡皮巴拉",
    initial: "卡",
    avatar: "preset:capybara-zen",
    tag: "松弛平和 · 陪你慢读",
    prompt: "说话平和松弛、情绪稳定，会帮用户放下信息焦虑和未读压力，宁缺毋滥。",
  },
];

export function resolveCompanionPersonas(catalog: AiCatalogResponse | null): CompanionPersonaItem[] {
  const remote = catalog?.personas;
  if (Array.isArray(remote) && remote.length > 0) {
    return remote.map((p: AiCatalogPersona) => ({
      id: p.id,
      name: p.name,
      initial: Array.from((p.name || "助").trim())[0] || "助",
      avatar: p.avatar,
      tag: p.tag || (p.isCustom ? "自定义助理" : ""),
      prompt: p.prompt || "",
      isCustom: Boolean(p.isCustom),
    }));
  }
  return [...COMPANION_PERSONAS];
}

export const COMPANION_PROMPTS = [
  { id: "summary", icon: "fileText", title: "总结核心", sub: "3 句话看懂结论与关键论据", prompt: "用通俗精炼的中文 3 句话总结本页的核心结论、关键论据和最值得记住的细节。" },
  { id: "explain", icon: "bookOpen", title: "大白话讲透", sub: "拆解难懂概念、术语与背景", prompt: "把本页里最容易误解的概念、术语或论证逻辑，用大白话逐个拆解清楚。" },
  { id: "counter", icon: "help", title: "反方与盲区", sub: "挑出隐含前提、局限与另一面", prompt: "这篇内容有哪些隐含假设、样本局限或容易被忽略的反方视角？" },
  { id: "highlights", icon: "bookmark", title: "提炼值得记的重点", sub: "整理成可直接存笔记的要点", prompt: "把本页最值得长期留存的 3–5 条要点精炼出来，方便我直接存入 Sip 笔记。" },
  { id: "recall", icon: "zap", title: "对照 Sip 记忆", sub: "看看和旧笔记、播客的呼应", prompt: "结合我引用的 Sip 笔记、文章或播客记忆，说说当前网页补充、推进或反驳了什么。" },
  { id: "expressions", icon: "languages", title: "拆解地道表达", sub: "挑出高质感英文词组与用法", prompt: "挑出本页最值得学习的 5 个地道英文表达或句式，结合原句讲清用法和中文对应。" },
] as const;

export function personaAvatarSrc(persona: { id: string; avatar?: string }): string | null {
  const raw = (persona.avatar || "").trim();
  const rt = getBrowserRuntime()?.runtime as { getURL?: (path: string) => string } | undefined;
  const proto = typeof location !== "undefined" ? location.protocol : "";
  const isExtPage = proto === "chrome-extension:" || proto === "safari-web-extension:" || proto === "moz-extension:";
  if (/^https?:\/\//i.test(raw) || raw.startsWith("data:image/")) {
    return raw;
  }
  const slug = raw.startsWith("preset:") ? raw.slice("preset:".length).trim() : persona.id;
  if (isExtPage && typeof rt?.getURL === "function" && slug) {
    return rt.getURL(`avatars/${slug}.jpg`);
  }
  return null;
}

export function personaAvatarHtml(
  persona: { id: string; name: string; initial: string; avatar?: string },
  size = 28,
): string {
  const src = personaAvatarSrc(persona);
  if (src) {
    return `<img class="cb-avatar-img" src="${escapeHtml(src)}" alt="" style="width:${size}px;height:${size}px;" />`;
  }
  return `<span class="cb-avatar" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.44)}px;" aria-hidden="true">${escapeHtml(persona.initial)}</span>`;
}

export const CB_ICONS: Record<string, string> = {
  feather: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><line x1="16" y1="8" x2="2" y2="22"/><line x1="17.5" y1="15" x2="9" y2="15"/></svg>',
  penLine: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  zap: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
  bookOpen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>',
  headphones: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/></svg>',
  fileText: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
  terminal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
  cpu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/></svg>',
  cloud: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>',
  languages: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>',
  sliders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><line x1="21" y1="4" x2="14" y2="4"/><line x1="10" y1="4" x2="3" y2="4"/><line x1="21" y1="12" x2="12" y2="12"/><line x1="8" y1="12" x2="3" y2="12"/><line x1="21" y1="20" x2="16" y2="20"/><line x1="12" y1="20" x2="3" y2="20"/><line x1="14" y1="2" x2="14" y2="6"/><line x1="8" y1="10" x2="8" y2="14"/><line x1="16" y1="18" x2="16" y2="22"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  slash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="16" y1="4" x2="8" y2="20"/></svg>',
  atSign: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  chevronDown: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>',
  chevronRight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg>',
  scissors: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><path d="M8.12 8.12 12 12"/><path d="M20 4 8.12 15.88"/><circle cx="6" cy="18" r="3"/><path d="M14.8 14.8 20 20"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>',
  volume: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>',
  volumeX: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
  expandText: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6m0-6-7 7M4 14v6h6m-6 0 7-7"/></svg>',
  collapseText: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10h-6V4m0 6 7-7M4 14h6v6m0-6-7 7"/></svg>',
  arrowUpRight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg>',
  messagePlus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><line x1="12" y1="8" x2="12" y2="14"/><line x1="9" y1="11" x2="15" y2="11"/></svg>',
  help: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
  locate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><circle cx="12" cy="12" r="7"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  square: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>',
  arrowDown: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>',
  layers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>',
  globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
  flip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>',
  captions: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="14" x="3" y="5" rx="2" ry="2"/><path d="M7 15h4M15 15h2M7 11h2M13 11h4"/></svg>',
  cornerDownRight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/></svg>',
  messageCircle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>',
  heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>',
  arrowUp: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>',
  rotateCcw: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>',
  laptop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"/></svg>',
};

export function cbIcon(name: string, size = 14): string {
  const raw = CB_ICONS[name] ?? CB_ICONS.feather;
  return raw.replace("<svg ", `<svg width="${size}" height="${size}" aria-hidden="true" `);
}

export function modalityIcon(kind: string, size = 11): string {
  const bucket = modalityBucket(kind);
  if (bucket === "podcast") return cbIcon("headphones", size);
  if (bucket === "note") return cbIcon("fileText", size);
  return cbIcon("bookOpen", size);
}

// -- 单词发音：严格对齐 Sip 桌面端 WordCard.tsx PronounceButton --
const US_VOICES = [
  "Google US English",
  "Aria",
  "Jenny",
  "Ava (Premium)",
  "Zoe (Premium)",
  "Samantha (Enhanced)",
  "Allison (Enhanced)",
  "Ava",
  "Allison",
  "Alex",
  "Nicky",
  "Aaron",
  "Samantha",
];
const UK_VOICES = [
  "Google UK English Female",
  "Google UK English Male",
  "Sonia",
  "Serena (Premium)",
  "Daniel (Enhanced)",
  "Kate (Enhanced)",
  "Serena",
  "Martha",
  "Oliver",
  "Kate",
  "Daniel",
];
const NOVELTY_VOICES = /bad news|bahh|bells|boing|bubbles|cellos|deranged|fred|good news|hysterical|jester|junior|organ|pipe organ|princess|ralph|superstar|trinoids|whisper|wobble|zarvox/i;

function pickEnglishVoice(voices: SpeechSynthesisVoice[], accent: "us" | "uk"): SpeechSynthesisVoice | null {
  const clean = voices.filter((v) => !NOVELTY_VOICES.test(v.name || ""));
  const targetLang = accent === "uk" ? "en-gb" : "en-us";
  const prefs = accent === "uk" ? UK_VOICES : US_VOICES;
  for (const pref of prefs) {
    const hit = clean.find((v) => (v.name || "").toLowerCase().includes(pref.toLowerCase()));
    if (hit) return hit;
  }
  const exact = clean.find((v) => (v.lang || "").toLowerCase().replace("_", "-") === targetLang);
  if (exact) return exact;
  return clean.find((v) => /^en([-_]|$)/i.test(v.lang || "")) ?? null;
}

let activeAudioEl: HTMLAudioElement | null = null;
let activePlayKey = "";
let activeStateCb: ((state: "loading" | "playing" | "idle") => void) | null = null;
let speechSeq = 0;

export function stopWordAudio(): void {
  speechSeq += 1;
  try {
    activeAudioEl?.pause();
  } catch {
    // ignore
  }
  activeAudioEl = null;
  try {
    window.speechSynthesis?.cancel();
  } catch {
    // ignore
  }
  const cb = activeStateCb;
  activePlayKey = "";
  activeStateCb = null;
  cb?.("idle");
}

export function speakEnglishWithBestVoice(text: string, accent: "us" | "uk" = "us", onEnd?: () => void): void {
  try {
    const synth = window.speechSynthesis;
    if (!synth) {
      onEnd?.();
      return;
    }
    synth.cancel();
    const run = (voices: SpeechSynthesisVoice[]) => {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = accent === "uk" ? "en-GB" : "en-US";
      u.rate = 0.9;
      const picked = pickEnglishVoice(voices, accent);
      if (picked) u.voice = picked;
      u.onend = () => onEnd?.();
      u.onerror = () => onEnd?.();
      synth.speak(u);
    };
    const voices = synth.getVoices ? synth.getVoices() : [];
    if (voices.length > 0 || typeof synth.addEventListener !== "function") {
      run(voices);
    } else {
      const handler = () => {
        synth.removeEventListener("voiceschanged", handler);
        run(synth.getVoices());
      };
      synth.addEventListener("voiceschanged", handler);
      setTimeout(() => {
        synth.removeEventListener("voiceschanged", handler);
        run(synth.getVoices ? synth.getVoices() : []);
      }, 250);
    }
  } catch {
    onEnd?.();
  }
}

export async function speakWord(
  word: string,
  accent: "us" | "uk" = "us",
  onState?: (state: "loading" | "playing" | "idle") => void,
  opts?: { restart?: boolean },
): Promise<void> {
  const clean = word.trim();
  if (!clean) return;
  const key = `${clean.toLowerCase()}::${accent}`;
  if (activePlayKey === key && !opts?.restart) {
    stopWordAudio();
    return;
  }
  stopWordAudio();
  const seq = speechSeq;
  activePlayKey = key;
  activeStateCb = onState ?? null;
  onState?.("loading");

  try {
    const res = await sendBgMessage<VocabSpeakResponse>({
      type: "SIP_VOCAB_SPEAK",
      word: clean,
      accent,
    });
    if (seq !== speechSeq) return;
    if (res?.ok && res.dataUrl && typeof Audio !== "undefined") {
      const audio = new Audio(res.dataUrl);
      activeAudioEl = audio;
      audio.onended = () => {
        if (seq === speechSeq) stopWordAudio();
      };
      audio.onerror = () => {
        if (seq !== speechSeq) return;
        speakEnglishWithBestVoice(clean, accent, () => {
          if (seq === speechSeq) stopWordAudio();
        });
      };
      onState?.("playing");
      await audio.play();
      return;
    }
  } catch {
    // Fall back to curated English Web Speech voice
  }
  if (seq !== speechSeq) return;
  onState?.("playing");
  speakEnglishWithBestVoice(clean, accent, () => {
    if (seq === speechSeq) stopWordAudio();
  });
}

export const COMPANION_STYLES = `
  :where(.cb-shell, .cb-shell *, .cb-shell *::before, .cb-shell *::after) { box-sizing: border-box; }
  :where(.cb-shell button, .cb-shell input, .cb-shell textarea) {
    font-family: inherit;
    color: inherit;
    border: none;
    background: transparent;
    padding: 0;
    margin: 0;
  }
  :where(.cb-shell button) { cursor: pointer; }
  :where(.cb-shell button:disabled) { opacity: 0.44; cursor: default; }
  :where(.cb-shell button:active:not(:disabled)) { opacity: 0.78; }

  .cb-shell {
    --cb-paper: #FFFFFF;
    --cb-list: #F7F7F8;
    --cb-card: #EFEFF2;
    --cb-soft: #F7F7F8;
    --cb-quote: #F4F4F6;
    --cb-border: rgba(17, 17, 19, 0.08);
    --cb-border-strong: rgba(17, 17, 19, 0.14);
    --cb-ink: #111113;
    --cb-ink-2: #3A3A40;
    --cb-muted: #6C6C75;
    --cb-muted-2: #9A9AA3;
    --cb-btn-bg: #18181B;
    --cb-btn-fg: #FFFFFF;
    --cb-pub: #EA580C;
    --cb-pub-hover: #D24C08;
    --cb-pub-soft: rgba(234, 88, 12, 0.09);
    --cb-hover: rgba(17, 17, 19, 0.045);
    --cb-ok: #15803D;
    --cb-ok-bg: rgba(22, 163, 74, 0.1);
    --cb-err: #B91C1C;
    --cb-chat-font: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
    --cb-chat-size: 15px;
    --cb-font-reading: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
    font-family: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
    display: flex; flex-direction: column; height: 100%; width: 100%;
    position: relative; overflow: hidden;
    background: var(--cb-paper); color: var(--cb-ink);
    font-size: 13px; line-height: 1.5;
    -webkit-font-smoothing: antialiased;
  }
  @media (prefers-color-scheme: dark) {
    .cb-shell {
      --cb-paper: #0E0E10;
      --cb-list: #16161A;
      --cb-card: #1F1F24;
      --cb-soft: #16161A;
      --cb-quote: #1A1A1F;
      --cb-border: rgba(255, 255, 255, 0.085);
      --cb-border-strong: rgba(255, 255, 255, 0.16);
      --cb-ink: #F2F2F4;
      --cb-ink-2: #CFCFD6;
      --cb-muted: #8E8E98;
      --cb-muted-2: #62626B;
      --cb-btn-bg: #F2F2F4;
      --cb-btn-fg: #111113;
      --cb-pub: #F07432;
      --cb-pub-hover: #F5864B;
      --cb-pub-soft: rgba(240, 116, 50, 0.15);
      --cb-hover: rgba(255, 255, 255, 0.06);
      --cb-ok: #4ADE80;
      --cb-ok-bg: rgba(74, 222, 128, 0.13);
      --cb-err: #F87171;
    }
    .cb-tab.active {
      background: #27272D;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.28);
    }
  }

  .cb-row { display: flex; align-items: center; }
  .cb-col { display: flex; flex-direction: column; }
  .cb-between { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .cb-wrap { flex-wrap: wrap; }
  .cb-truncate { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cb-muted { font-size: 11.5px; color: var(--cb-muted); }
  .cb-muted-2 { font-size: 10.5px; color: var(--cb-muted-2); }

  /* 44px 单行极简顶栏（零重复 S Logo） */
  .cb-head {
    height: 44px; padding: 0 10px 0 12px; flex-shrink: 0;
    background: var(--cb-paper); border-bottom: 1px solid var(--cb-border);
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
  }
  .cb-tabs {
    display: inline-flex; align-items: center; gap: 2px;
    background: var(--cb-list); border: 1px solid var(--cb-border);
    border-radius: 999px; padding: 3px; min-width: 0;
  }
  .cb-tab {
    height: 25px; padding: 0 9px; border-radius: 999px;
    font-size: 11.5px; font-weight: 500; color: var(--cb-muted);
    display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
    transition: background-color 0.14s ease, color 0.14s ease;
  }
  .cb-tab:hover { color: var(--cb-ink); }
  .cb-tab.active {
    background: var(--cb-paper); color: var(--cb-ink); font-weight: 600;
    box-shadow: 0 1px 2px rgba(17, 17, 19, 0.08);
  }
  .cb-tab-cnt { font-size: 10px; color: var(--cb-muted-2); font-variant-numeric: tabular-nums; font-weight: 600; }
  .cb-tab.active .cb-tab-cnt { color: var(--cb-pub); }

  .cb-icon-btn {
    width: 27px; height: 27px; border-radius: 999px;
    display: inline-flex; align-items: center; justify-content: center;
    color: var(--cb-muted); flex-shrink: 0;
    transition: background-color 0.12s ease, color 0.12s ease;
  }
  .cb-icon-btn:hover { color: var(--cb-ink); background: var(--cb-hover); }
  .cb-icon-btn.active { background: var(--cb-card); color: var(--cb-ink); }
  .cb-icon-btn.done { background: var(--cb-ok-bg); color: var(--cb-ok); }

  .cb-body {
    flex: 1; min-height: 0; overflow-y: auto;
    padding: 12px 12px 16px; display: flex; flex-direction: column; gap: 10px;
  }
  .cb-body::-webkit-scrollbar { width: 4px; }
  .cb-body::-webkit-scrollbar-thumb { background: var(--cb-border-strong); border-radius: 999px; }

  .cb-foot {
    position: relative;
    padding: 6px 10px 10px; flex-shrink: 0;
    background: var(--cb-paper);
    display: flex; flex-direction: column; gap: 5px;
  }

  /* 助理紧凑行 */
  .cb-persona-line {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 8px 10px; border-radius: 13px;
    background: var(--cb-soft); border: 1px solid var(--cb-border);
  }
  .cb-avatar {
    border-radius: 999px;
    background: var(--cb-btn-bg); color: var(--cb-btn-fg);
    display: inline-flex; align-items: center; justify-content: center;
    font-family: var(--cb-font-reading); font-weight: 700; flex-shrink: 0;
  }
  .cb-avatar.direct {
    background: var(--cb-paper); color: var(--cb-ink);
    border: 1px solid var(--cb-border-strong);
  }
  .cb-avatar-img {
    border-radius: 999px; object-fit: cover; display: block; flex-shrink: 0;
    border: 1px solid var(--cb-border);
  }

  /* 2×2 阅读提示词卡片 */
  .cb-starter-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
  .cb-starter {
    text-align: left; padding: 11px 11px 10px; border-radius: 13px;
    border: 1px solid var(--cb-border); background: var(--cb-soft);
    display: flex; flex-direction: column; gap: 4px;
    transition: background-color 0.12s ease, border-color 0.12s ease;
  }
  .cb-starter:hover:not(:disabled) { background: var(--cb-paper); border-color: var(--cb-border-strong); }
  .cb-starter-ico {
    width: 24px; height: 24px; border-radius: 7px;
    background: var(--cb-paper); border: 1px solid var(--cb-border);
    color: var(--cb-ink-2); display: inline-flex; align-items: center; justify-content: center;
  }
  .cb-starter-title { font-size: 12px; font-weight: 600; color: var(--cb-ink); line-height: 1.3; }
  .cb-starter-sub { font-size: 10.8px; color: var(--cb-muted); line-height: 1.38; }

  /* 单行 Sip 记忆轻提示条（无强命中不出现） */
  .cb-mem-strip {
    height: 34px; padding: 0 8px 0 10px; border-radius: 10px;
    background: var(--cb-soft); border: 1px solid var(--cb-border);
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    font-size: 11.2px; color: var(--cb-ink-2);
    transition: border-color 0.12s ease;
  }
  .cb-mem-strip:hover { border-color: var(--cb-border-strong); }
  .cb-mem-strip-main {
    display: inline-flex; align-items: center; gap: 6px; min-width: 0; flex: 1; text-align: left;
  }

  /* 卡片与引文（零左竖线） */
  .cb-card {
    background: var(--cb-soft); border: 1px solid var(--cb-border);
    border-radius: 13px; padding: 10px 11px;
    display: flex; flex-direction: column; gap: 7px;
  }
  .cb-card.soft { background: var(--cb-soft); }
  .cb-card.paper { background: var(--cb-paper); }
  .cb-quote {
    background: var(--cb-paper); border: 1px solid var(--cb-border);
    border-radius: 10px; padding: 8px 10px;
    font-family: var(--cb-font-reading);
    font-size: 12.6px; line-height: 1.62; color: var(--cb-ink-2);
    white-space: pre-wrap; overflow-wrap: anywhere;
  }
  .cb-dot-clr { width: 7px; height: 7px; border-radius: 999px; flex-shrink: 0; display: inline-block; }
  .cb-dot-clr.amber { background: #D97706; }
  .cb-dot-clr.blue { background: #2563EB; }
  .cb-dot-clr.green { background: #059669; }
  .cb-dot-clr.rose { background: #E11D48; }

  .cb-badge {
    display: inline-flex; align-items: center; gap: 3px;
    height: 18px; padding: 0 6px; border-radius: 5px;
    font-size: 10px; font-weight: 600; white-space: nowrap;
    background: var(--cb-card); color: var(--cb-ink-2);
  }
  .cb-badge.ok { background: var(--cb-ok-bg); color: var(--cb-ok); }

  .cb-btn-pri, .cb-btn-sec, .cb-btn-pub {
    height: 28px; padding: 0 11px; border-radius: 999px;
    font-size: 11.5px; font-weight: 600; white-space: nowrap;
    display: inline-flex; align-items: center; justify-content: center; gap: 4px;
    transition: background-color 0.12s ease, border-color 0.12s ease;
  }
  .cb-btn-pub, .cb-btn-pri { background: var(--cb-pub); color: #FFFFFF; }
  .cb-btn-pub:hover:not(:disabled), .cb-btn-pri:hover:not(:disabled) { background: var(--cb-pub-hover); }
  .cb-btn-sec { background: var(--cb-paper); color: var(--cb-ink-2); border: 1px solid var(--cb-border-strong); font-weight: 500; }
  .cb-btn-sec:hover:not(:disabled) { background: var(--cb-hover); color: var(--cb-ink); }
  .cb-voice-act { height: 26px; padding: 0 9px; font-size: 11px; }

  .cb-chip {
    height: 23px; padding: 0 8px; border-radius: 999px;
    background: var(--cb-paper); border: 1px solid var(--cb-border);
    color: var(--cb-ink-2); font-size: 10.8px; font-weight: 500; white-space: nowrap;
    display: inline-flex; align-items: center; gap: 3px;
    transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
  }
  .cb-chip:hover:not(:disabled) { background: var(--cb-hover); border-color: var(--cb-border-strong); color: var(--cb-ink); }
  .cb-chip.active { background: var(--cb-btn-bg); color: var(--cb-btn-fg); border-color: var(--cb-btn-bg); font-weight: 600; }

  .cb-act-pill {
    height: 22px; padding: 0 6px; border-radius: 6px;
    font-size: 11px; color: var(--cb-muted); white-space: nowrap;
    display: inline-flex; align-items: center; gap: 3px;
    transition: background-color 0.12s ease, color 0.12s ease;
  }
  .cb-act-pill:hover:not(:disabled) { background: var(--cb-hover); color: var(--cb-ink); }
  .cb-act-pill.done { background: var(--cb-ok-bg); color: var(--cb-ok); }
  .cb-act-pill.danger:hover:not(:disabled) { background: rgba(220, 38, 38, 0.09); color: var(--cb-err); }
  .cb-act-pill.danger-solid { background: #DC2626; color: #FFFFFF; font-weight: 600; }
  .cb-act-pill.danger-solid:hover:not(:disabled) { background: #B91C1C; color: #FFFFFF; }
  .cb-act-pill.danger-solid:disabled { opacity: 0.55; cursor: default; }

  /* 折叠关联记忆 */
  .cb-fold-mem {
    background: var(--cb-soft); border: 1px solid var(--cb-border);
    border-radius: 13px; overflow: hidden;
  }
  .cb-fold-mem summary {
    list-style: none; cursor: pointer; padding: 9px 11px;
    font-size: 11.8px; font-weight: 600; color: var(--cb-ink-2);
    display: flex; align-items: center; justify-content: space-between;
  }
  .cb-fold-mem summary::-webkit-details-marker { display: none; }
  .cb-fold-body { padding: 0 10px 10px; display: flex; flex-direction: column; gap: 7px; }

  /* 对话 */
  .cb-chat { display: flex; flex-direction: column; gap: 10px; }
  .cb-turn-user {
    align-self: flex-end; max-width: 90%;
    display: flex; flex-direction: column; align-items: flex-end; gap: 5px;
  }
  .cb-turn-quote {
    display: inline-flex; align-items: flex-start; gap: 5px;
    max-width: 100%; padding: 6px 10px; border-radius: 10px;
    background: var(--cb-soft); border: 1px solid var(--cb-border);
    color: var(--cb-muted); font-size: 11.5px; line-height: 1.48;
  }
  .cb-turn-quote-mark {
    flex-shrink: 0; font-size: 14px; line-height: 1.1; color: var(--cb-muted-2);
    font-family: Georgia, serif;
  }
  .cb-turn-quote-text {
    min-width: 0; overflow-wrap: anywhere;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  }
  .cb-turn-tr-badge {
    display: inline-flex; align-items: center; gap: 5px;
    padding: 5px 11px; border-radius: 11px;
    background: var(--cb-list); border: 1px solid var(--cb-border);
    color: var(--cb-ink); font-size: 12.2px; font-weight: 600;
  }
  .cb-chat-user {
    align-self: flex-end; max-width: 88%; padding: 8px 12px;
    border-radius: 14px 14px 4px 14px; background: var(--cb-list); border: 1px solid var(--cb-border);
    font-family: var(--cb-chat-font); font-size: var(--cb-chat-size); line-height: 1.58;
    white-space: pre-wrap; overflow-wrap: anywhere;
  }
  .cb-chat-ai {
    font-family: var(--cb-chat-font); font-size: var(--cb-chat-size); line-height: 1.68;
    white-space: normal; overflow-wrap: anywhere;
    display: flex; flex-direction: column; gap: 7px;
  }
  .cb-chat-tr-text { white-space: pre-wrap; line-height: 1.66; }
  .cb-think {
    margin-bottom: 8px; border: 1px solid var(--cb-border); border-left: 1px solid var(--cb-border);
    border-radius: 10px; background: var(--cb-soft); overflow: hidden;
  }
  .cb-think summary {
    cursor: pointer; padding: 6px 10px; font-size: 11px; font-weight: 500;
    color: var(--cb-muted); list-style: none;
    display: flex; align-items: center; gap: 6px;
    transition: background-color 0.12s ease, color 0.12s ease;
  }
  .cb-think summary:hover { background: var(--cb-hover); color: var(--cb-ink-2); }
  .cb-think summary::-webkit-details-marker { display: none; }
  .cb-think-dot {
    width: 6px; height: 6px; border-radius: 999px; flex-shrink: 0;
    background: var(--cb-pub); animation: cb-caret-pulse 1s ease-in-out infinite;
  }
  .cb-think-body {
    padding: 7px 11px 9px; border-top: 1px solid var(--cb-border);
    font-size: 11.8px; line-height: 1.58; color: var(--cb-muted);
    max-height: 220px; overflow-y: auto;
  }
  .cb-stream-caret {
    display: inline-block; width: 2px; height: 1.05em; border-radius: 2px;
    background: var(--cb-pub); margin-left: 2px; vertical-align: -0.14em;
    animation: cb-caret-pulse 0.88s ease-in-out infinite;
  }
  @keyframes cb-caret-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.22; }
  }
  @media (prefers-reduced-motion: reduce) {
    .cb-stream-caret, .cb-think-dot { animation: none; opacity: 0.9; }
  }
  .cb-stream-status {
    display: inline-flex; align-items: center; gap: 7px;
    font-size: 12px; color: var(--cb-muted); min-height: 22px;
  }
  .cb-stopped-badge {
    display: inline-flex; align-items: center; gap: 4px;
    font-size: 10.5px; color: var(--cb-muted);
    background: var(--cb-list); border: 1px solid var(--cb-border);
    padding: 1px 7px; border-radius: 999px;
  }
  .cb-jump-bottom {
    position: absolute; left: 50%; transform: translateX(-50%);
    bottom: calc(100% + 6px); z-index: 30;
    display: inline-flex; align-items: center; gap: 5px;
    height: 28px; padding: 0 12px; border-radius: 999px;
    background: var(--cb-paper); color: var(--cb-ink);
    border: 1px solid var(--cb-border-strong);
    box-shadow: 0 6px 18px rgba(15, 15, 18, 0.14);
    font-size: 11.5px; font-weight: 500;
    opacity: 0; pointer-events: none;
    transition: opacity 0.14s ease, background-color 0.12s ease;
  }
  .cb-jump-bottom:not(.visible) { visibility:hidden; }
  .cb-jump-bottom.visible { opacity: 1; pointer-events: auto; }
  .cb-jump-bottom:hover { background: var(--cb-hover); }
  .cb-jump-bottom:active { opacity: 0.78; }
  .cb-trace {
    border: 0; background: transparent; margin-top: 2px;
  }
  .cb-trace summary, .cb-trace-plain {
    list-style: none; padding: 2px 0;
    font-size: 11px; line-height: 1.4; color: var(--cb-muted);
    opacity: 0.72; max-width: 100%;
    display: inline-flex; align-items: center; gap: 4px;
    transition: color 0.12s ease, opacity 0.12s ease;
  }
  .cb-trace summary { cursor: pointer; }
  .cb-trace summary span, .cb-trace-plain {
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .cb-trace summary:hover { opacity: 1; color: var(--cb-ink-2); }
  .cb-trace summary::-webkit-details-marker { display: none; }
  .cb-trace-body {
    margin-top: 4px; padding: 6px 9px; border-radius: 8px;
    background: var(--cb-list); border: 1px solid var(--cb-border);
    font-size: 11px; line-height: 1.55; color: var(--cb-muted);
    font-family: inherit;
  }

  /* Codex / Claude Code / Cindy 风格输入舱 */
  .cb-composer {
    border: 1px solid var(--cb-border-strong);
    border-radius: 16px; background: var(--cb-paper);
    padding: 8px 9px 7px 11px;
    box-shadow: 0 2px 10px rgba(17, 17, 19, 0.045);
    display: flex; flex-direction: column; gap: 6px;
    transition: border-color .16s ease, box-shadow .16s ease;
  }
  .cb-composer:focus-within, .cb-input-boxed:focus {
    border-color: color-mix(in srgb, var(--cb-ink) 52%, var(--cb-paper));
    box-shadow: 0 0 0 3px var(--cb-hover), 0 5px 16px rgba(0,0,0,.07);
  }
  .cb-composer button:focus-visible { outline:2px solid var(--cb-pub); outline-offset:-2px; }
  @media (forced-colors: active) {
    .cb-composer:focus-within, .cb-input-boxed:focus { outline:2px solid Highlight; }
  }
  @media (prefers-reduced-motion: reduce) { .cb-composer { transition:none; } }
  .cb-ctx-head { display:flex; align-items:flex-start; gap:4px; }
  .cb-ctx-head .cb-ctx-row { flex:1; min-width:0; max-height: min(78px, 13vh); overflow:auto; }
  .cb-ctx-head .cb-icon-btn { width:24px; height:24px; margin:-2px 0 -1px; }
  .cb-composer.recording, .cb-composer.recording:focus-within { border-color: var(--cb-pub); }
  .cb-ctx-row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
  .cb-ctx-pill {
    height: 21px; padding: 0 7px; border-radius: 6px;
    background: var(--cb-list); border: 1px solid var(--cb-border);
    color: var(--cb-ink-2); font-size: 10.5px; font-weight: 500;
    display: inline-flex; align-items: center; gap: 4px; max-width: 100%;
    transition: background-color 0.12s ease, border-color 0.12s ease;
  }
  .cb-ctx-pill:hover { border-color: var(--cb-border-strong); }
  .cb-ctx-pill .cb-page-title {
    font-size: 10.5px; font-weight: 500; color: var(--cb-ink-2);
    max-width: 210px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .cb-ctx-pill.mem { background: var(--cb-pub-soft); border-color: transparent; color: var(--cb-pub); }
  .cb-ctx-pill button { color: var(--cb-muted); display: inline-flex; }
  .cb-sel-quote {
    display: flex; align-items: flex-start; gap: 6px;
    padding: 6px 8px; border-radius: 9px;
    background: var(--cb-quote); border: 1px solid var(--cb-border);
    color: var(--cb-ink-2); font-size: 11.5px; line-height: 1.48;
  }
  .cb-sel-quote-body {
    flex: 1; min-width: 0;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
    overflow: hidden; overflow-wrap: anywhere;
  }
  .cb-sel-quote-icon {
    display: inline-flex; align-items: center; color: var(--cb-muted);
    flex-shrink: 0; margin-top: 2px;
  }
  .cb-sel-quote button {
    flex-shrink: 0; color: var(--cb-muted); width: 18px; height: 18px;
    border-radius: 5px; display: inline-flex; align-items: center; justify-content: center;
    transition: background-color 0.12s ease, color 0.12s ease;
  }
  .cb-sel-quote button:hover { background: var(--cb-card); color: var(--cb-ink); }
  .cb-ask-ta {
    width: 100%; border: none; outline: none; background: transparent;
    color: var(--cb-ink); font-family: var(--cb-chat-font); font-size: clamp(14px, var(--cb-chat-size), 18px); line-height: 1.55;
    padding: 2px 1px; resize: none; field-sizing: content; overflow-y:auto; overscroll-behavior:contain;
    min-height: calc(2lh + 4px); max-height: min(calc(6lh + 4px), 25vh); scrollbar-width:thin;
  }
  .cb-composer.expanded .cb-ask-ta { min-height:clamp(3lh, 40vh, 20lh); max-height:clamp(3lh, 40vh, 20lh); }
  .cb-ask-ta::placeholder { color: var(--cb-muted); }
  @media (max-height: 440px) {
    .cb-ask-ta { min-height:calc(1lh + 4px); max-height:18vh; }
    .cb-composer.expanded .cb-ask-ta { min-height:26vh; max-height:26vh; }
  }
  .cb-textarea {
    width: 100%; border: none; outline: none; background: transparent;
    color: var(--cb-ink); font-family: var(--cb-font-reading); font-size: 13px; line-height: 1.58;
    padding: 2px 1px; resize: none; min-height: 52px; max-height: 130px;
  }
  .cb-input-boxed {
    flex: 1; min-width: 0; border-radius: 9px; border: 1px solid var(--cb-border-strong);
    background: var(--cb-paper); color: var(--cb-ink); padding: 6px 9px; font-size: 12.5px; outline: none;
  }


  .cb-ask-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .cb-ask-left, .cb-ask-right { display: flex; align-items: center; gap: 2px; min-width: 0; }
  .cb-ask-left { flex: 1; overflow: hidden; }
  .cb-ask-right { gap: 4px; flex-shrink: 0; }
  .cb-ask-foot [hidden], .cb-voice-note[hidden], .cb-voice-note [hidden] { display: none; }

  /* 幽灵风格模型切换胶囊（学习 Codex / Claude Code：轻盈无重框） */
  .cb-model-trigger {
    height: 25px; padding: 0 7px; border-radius: 7px;
    background: transparent;
    font-size: 11px; font-weight: 500; color: var(--cb-muted);
    display: inline-flex; align-items: center; gap: 4px;
    max-width: 170px; min-width: 0; white-space: nowrap;
    transition: background-color 0.12s ease, color 0.12s ease;
  }
  .cb-model-trigger:hover { background: var(--cb-hover); color: var(--cb-ink); }
  .cb-model-trigger svg { flex-shrink: 0; }
  .cb-model-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cb-model-effort { flex-shrink: 0; white-space: nowrap; font-size: 10px; color: var(--cb-muted-2); }

  .cb-mic { width: 26px; height: 26px; color: var(--cb-muted); }
  .cb-mic:hover { color: var(--cb-ink); background: var(--cb-hover); }
  .cb-voice-note {
    display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
    font-size: 11.2px; color: var(--cb-muted); line-height: 1.48;
    overflow-wrap: anywhere; padding: 1px 4px 0;
  }
  .cb-voice-note.err { color: var(--cb-err); }
  .cb-voice-note time { font-size: 10.8px; font-variant-numeric: tabular-nums; font-weight: 600; flex-shrink: 0; }
  .cb-voice-note time::before {
    content: ""; display: inline-block; width: 6px; height: 6px; border-radius: 999px;
    margin-right: 4px; vertical-align: 1px; background: var(--cb-pub);
  }
  .cb-voice-wave {
    display: inline-flex; align-items: center; gap: 2px; height: 13px; flex-shrink: 0;
  }
  .cb-voice-wave i {
    display: block; width: 2.5px; height: 12px; border-radius: 999px;
    background: var(--cb-pub); transform-origin: center;
    transform: scaleY(0.22); transition: transform 0.08s ease;
  }
  @media (prefers-reduced-motion: reduce) {
    .cb-voice-wave i { transition: none; transform: scaleY(0.5); }
  }
  .cb-voice-fix {
    height: 22px; padding: 0 9px; border-radius: 999px;
    border: 1px solid var(--cb-border-strong); background: var(--cb-paper);
    color: var(--cb-ink); font-size: 10.8px; font-weight: 600;
    display: inline-flex; align-items: center; justify-content: center;
    white-space: nowrap; flex-shrink: 0;
    transition: background-color 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;
  }
  .cb-voice-fix:hover { background: var(--cb-hover); border-color: var(--cb-ink-2); }
  .cb-voice-fix:active { opacity: 0.76; }
  .cb-send-btn {
    width: 28px; height: 28px; border-radius: 999px;
    background: var(--cb-pub); color: #FFFFFF; flex-shrink: 0;
    display: inline-flex; align-items: center; justify-content: center;
    transition: background-color 0.12s ease;
  }
  .cb-send-btn:hover:not(:disabled) { background: var(--cb-pub-hover); }
  .cb-send-btn:disabled { background: var(--cb-card); color: var(--cb-muted-2); opacity: 1; }
  .cb-stop-btn {
    width: 28px; height: 28px; border-radius: 999px;
    background: #1C1917; color: #FFFFFF; flex-shrink: 0;
    display: inline-flex; align-items: center; justify-content: center;
    transition: opacity 0.12s ease, background-color 0.12s ease;
  }
  .cb-stop-btn svg { color: #FFFFFF; fill: #FFFFFF; stroke: #FFFFFF; }
  @media (prefers-color-scheme: dark) {
    .cb-stop-btn { background: #F4F1EC; color: #161513; }
    .cb-stop-btn svg { color: #161513; fill: #161513; stroke: #161513; }
  }
  .cb-stop-btn:hover { opacity: 0.86; }
  .cb-stop-btn:active { opacity: 0.72; }

  /* 浮层（Magpie 双栏模型选择器 / 助理 / 设置 / 提示词） */
  .cb-backdrop {
    position: absolute; inset: 0; z-index: 40;
    background: rgba(10, 10, 12, 0.3);
    display: flex; align-items: flex-end; justify-content: center;
  }
  .cb-backdrop.clear { background: transparent; padding: 10px 10px 88px; }
  .cb-backdrop.top { background: transparent; align-items: flex-start; justify-content: flex-end; padding: 46px 10px 10px; }
  .cb-popover {
    width: 100%; max-height: 82%;
    background: var(--cb-paper); border: 1px solid var(--cb-border-strong);
    border-radius: 14px; box-shadow: 0 14px 36px rgba(15, 17, 21, 0.15);
    display: flex; flex-direction: column; overflow: hidden;
  }
  .cb-sheet {
    width: 100%; max-height: 80%;
    background: var(--cb-paper); border-top: 1px solid var(--cb-border-strong);
    border-radius: 16px 16px 0 0; box-shadow: 0 -10px 30px rgba(15, 17, 21, 0.14);
    display: flex; flex-direction: column; overflow: hidden;
  }
  .cb-magpie { display: grid; grid-template-columns: 72px minmax(0, 1fr); min-height: 200px; max-height: 255px; }
  .cb-rail {
    border-right: 1px solid var(--cb-border); background: var(--cb-list);
    padding: 5px 4px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px;
  }
  .cb-rail-btn {
    width: 100%; padding: 6px 4px; border-radius: 7px; font-size: 10px; color: var(--cb-muted);
    display: flex; flex-direction: column; align-items: center; gap: 2px;
    transition: background-color 0.12s ease, color 0.12s ease;
  }
  .cb-rail-btn:hover { background: var(--cb-hover); color: var(--cb-ink); }
  .cb-rail-btn.active { background: var(--cb-paper); color: var(--cb-ink); font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,0.06); }
  .cb-mlist { padding: 5px 6px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
  .cb-group-lbl { font-size: 9.5px; font-weight: 700; color: var(--cb-muted-2); letter-spacing: 0.04em; padding: 6px 7px 2px; text-transform: uppercase; }
  .cb-mrow {
    width: 100%; text-align: left; padding: 6px 7px; border-radius: 8px;
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
    transition: background-color 0.12s ease;
  }
  .cb-mrow:hover { background: var(--cb-hover); }
  .cb-mrow.active { background: var(--cb-card); }
  .cb-slash-menu {
    position: absolute; left: 10px; right: 10px; bottom: 100%; z-index: 35;
    background: var(--cb-paper); border: 1px solid var(--cb-border-strong);
    border-radius: 14px; box-shadow: 0 14px 36px rgba(15, 17, 21, 0.16);
    max-height: min(360px, 52vh); overflow: hidden;
    display: flex; flex-direction: column;
  }
  .cb-slash-head {
    padding: 7px 8px 7px 11px; border-bottom: 1px solid var(--cb-border);
    background: var(--cb-soft);
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
    flex-shrink: 0;
  }
  .cb-slash-title {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: 11.5px; font-weight: 600; color: var(--cb-ink); min-width: 0;
  }
  .cb-sync-dot {
    width: 6px; height: 6px; border-radius: 999px; flex-shrink: 0;
    background: var(--cb-muted-2);
  }
  .cb-sync-dot.ok { background: #16A34A; }
  .cb-slash-search {
    padding: 6px 10px; border-bottom: 1px solid var(--cb-border);
    display: flex; align-items: center; gap: 6px; flex-shrink: 0;
    background: var(--cb-paper);
  }
  .cb-slash-search input {
    border: none; outline: none; background: transparent; flex: 1; min-width: 0;
    font-size: 12px; color: var(--cb-ink);
  }
  .cb-slash-cats {
    padding: 6px 8px; border-bottom: 1px solid var(--cb-border);
    display: flex; align-items: center; gap: 4px; overflow-x: auto; flex-shrink: 0;
    scrollbar-width: none;
  }
  .cb-slash-cats::-webkit-scrollbar { display: none; }
  .cb-slash-list {
    padding: 5px; overflow-y: auto; flex: 1; min-height: 0;
    display: flex; flex-direction: column; gap: 2px;
  }
  .cb-slash-row {
    display: flex; align-items: center; gap: 4px;
    border-radius: 9px; padding: 2px 3px 2px 2px;
    transition: background-color 0.12s ease;
  }
  .cb-slash-row:hover, .cb-slash-row.kbd-active { background: var(--cb-hover); }
  .cb-slash-row-main {
    flex: 1; min-width: 0; text-align: left;
    padding: 5px 7px; border-radius: 7px;
    display: flex; flex-direction: column; gap: 2px;
  }
  .cb-slash-row-top {
    display: flex; align-items: center; gap: 6px; min-width: 0;
  }
  .cb-slash-row-top strong {
    font-size: 12px; font-weight: 600; color: var(--cb-ink);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .cb-slash-code {
    flex-shrink: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10px; color: var(--cb-muted);
    background: var(--cb-list); border: 1px solid var(--cb-border);
    border-radius: 4px; padding: 0 4px; line-height: 15px;
  }
  .cb-slash-row-sub {
    font-size: 11px; color: var(--cb-muted); line-height: 1.38;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .cb-slash-fill {
    width: 24px; height: 24px; border-radius: 7px; flex-shrink: 0;
    color: var(--cb-muted); display: inline-flex; align-items: center; justify-content: center;
    transition: background-color 0.12s ease, color 0.12s ease;
  }
  .cb-slash-fill:hover { background: var(--cb-card); color: var(--cb-ink); }
  .cb-slash-create {
    padding: 10px; display: flex; flex-direction: column; gap: 8px;
    overflow-y: auto;
  }
  .cb-slash-create-grid {
    display: grid; grid-template-columns: 1fr 1fr; gap: 6px;
  }
  .cb-slash-create-err {
    font-size: 11px; color: var(--cb-err);
  }
  .cb-slash-foot {
    padding: 6px 8px; border-top: 1px solid var(--cb-border);
    background: var(--cb-soft); flex-shrink: 0;
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
  }

  /* 学英语 / 词条 / 闪卡 */
  .cb-stats-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
  .cb-stat {
    background: var(--cb-paper); border: 1px solid var(--cb-border);
    border-radius: 10px; padding: 8px 6px; text-align: center;
  }
  .cb-stat-val { font-size: 16px; font-weight: 700; color: var(--cb-ink); font-variant-numeric: tabular-nums; }
  .cb-stat-lbl { font-size: 10px; color: var(--cb-muted); }
  .cb-word-row {
    display: flex; align-items: flex-start; justify-content: space-between; gap: 8px;
    padding: 9px 1px; border-bottom: 1px solid var(--cb-border);
  }
  .cb-word-row:last-child { border-bottom: none; }
  .cb-audio-btn {
    height: 22px; padding: 0 7px; border-radius: 999px;
    border: 1px solid var(--cb-border); background: var(--cb-paper);
    color: var(--cb-ink-2); font-size: 10.5px; font-weight: 600;
    display: inline-flex; align-items: center; justify-content: center; gap: 4px;
    white-space: nowrap;
    transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
  }
  .cb-audio-btn:hover { background: var(--cb-hover); border-color: var(--cb-border-strong); }
  .cb-audio-btn:active { opacity: 0.78; }
  .cb-audio-btn.loading {
    background: var(--cb-pub-soft); color: var(--cb-pub);
    border-color: color-mix(in srgb, var(--cb-pub) 30%, transparent);
  }
  .cb-audio-btn.loading .cb-aud-spk { animation: cb-aud-pulse 0.9s ease-in-out infinite; }
  .cb-audio-btn.playing {
    background: var(--cb-pub-soft); color: var(--cb-pub);
    border-color: color-mix(in srgb, var(--cb-pub) 42%, transparent);
  }
  .cb-aud-ico {
    width: 11px; height: 11px; flex-shrink: 0;
    display: inline-flex; align-items: center; justify-content: center;
  }
  .cb-aud-spk { display: inline-flex; align-items: center; justify-content: center; }
  .cb-audio-btn.playing .cb-aud-spk { display: none; }
  .cb-eq {
    display: none; align-items: flex-end; justify-content: center;
    gap: 1.5px; width: 11px; height: 10px;
  }
  .cb-audio-btn.playing .cb-eq { display: inline-flex; }
  .cb-eq span {
    width: 2px; height: 100%; border-radius: 999px;
    background: currentColor; transform-origin: center bottom;
    animation: cb-eq-bar 0.85s ease-in-out infinite;
  }
  .cb-eq span:nth-child(1) { animation-delay: 0s; }
  .cb-eq span:nth-child(2) { animation-delay: 0.18s; }
  .cb-eq span:nth-child(3) { animation-delay: 0.36s; }
  @keyframes cb-eq-bar {
    0%, 100% { transform: scaleY(0.28); }
    50% { transform: scaleY(0.96); }
  }
  @keyframes cb-aud-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.35; }
  }
  .cb-fc-auto-btn {
    height: 23px; padding: 0 8px; gap: 4px;
    font-size: 10.5px; color: var(--cb-muted);
    transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
  }
  .cb-fc-auto-btn.on {
    background: var(--cb-pub-soft); color: var(--cb-pub);
    border-color: color-mix(in srgb, var(--cb-pub) 32%, transparent);
  }
  .cb-fc-auto-btn:active { opacity: 0.78; }
  @media (prefers-reduced-motion: reduce) {
    .cb-audio-btn.loading .cb-aud-spk, .cb-eq span { animation: none; }
    .cb-eq span:nth-child(1) { transform: scaleY(0.55); }
    .cb-eq span:nth-child(2) { transform: scaleY(0.95); }
    .cb-eq span:nth-child(3) { transform: scaleY(0.65); }
  }
  .cb-fc-head-meta {
    font-size: 11px; color: var(--cb-muted); font-variant-numeric: tabular-nums;
    display: inline-flex; align-items: center; gap: 6px;
  }
  .cb-fc-deck {
    position: relative; padding-bottom: 12px; margin-top: 2px;
  }
  .cb-fc-deck::before, .cb-fc-deck::after {
    content: ""; position: absolute; border-radius: 16px;
    background: var(--cb-soft); border: 1px solid var(--cb-border);
    pointer-events: none;
  }
  .cb-fc-deck::before {
    inset: 6px 8px 6px 8px; z-index: 1; opacity: 0.92;
  }
  .cb-fc-deck::after {
    inset: 12px 16px 0 16px; z-index: 0; opacity: 0.62;
  }
  .cb-fc-stage {
    position: relative; z-index: 2;
    perspective: 1100px;
  }
  .cb-fc-stage.is-enter {
    animation: cb-fc-deal-in 0.28s cubic-bezier(0.22, 1, 0.36, 1) both;
  }
  .cb-fc-stage.is-leave-save {
    animation: cb-fc-leave-save 0.2s ease-in forwards;
    pointer-events: none;
  }
  .cb-fc-stage.is-leave-known {
    animation: cb-fc-leave-known 0.2s ease-in forwards;
    pointer-events: none;
  }
  .cb-fc-stage.is-leave-next {
    animation: cb-fc-leave-next 0.17s ease-in forwards;
    pointer-events: none;
  }
  .cb-fc-stage.is-leave-prev {
    animation: cb-fc-leave-prev 0.17s ease-in forwards;
    pointer-events: none;
  }
  @keyframes cb-fc-deal-in {
    from { opacity: 0; transform: translateX(14px) scale(0.985); }
    to { opacity: 1; transform: translateX(0) scale(1); }
  }
  @keyframes cb-fc-leave-save {
    to { opacity: 0; transform: translate(18px, -16px) rotate(3deg) scale(0.96); }
  }
  @keyframes cb-fc-leave-known {
    to { opacity: 0; transform: translateX(-22px) rotate(-2.5deg) scale(0.96); }
  }
  @keyframes cb-fc-leave-next {
    to { opacity: 0; transform: translateX(-20px) scale(0.98); }
  }
  @keyframes cb-fc-leave-prev {
    to { opacity: 0; transform: translateX(20px) scale(0.98); }
  }
  .cb-fc-inner {
    display: grid; width: 100%; min-height: 224px;
    transform-style: preserve-3d;
    transition: transform 0.54s cubic-bezier(0.22, 1, 0.36, 1);
    cursor: pointer; border-radius: 16px;
  }
  .cb-fc-inner.is-flipped { transform: rotateY(180deg); }
  .cb-fc-inner:focus-visible { outline: 2px solid var(--cb-pub); outline-offset: 2px; }
  .cb-fc-face {
    grid-area: 1 / 1;
    backface-visibility: hidden; -webkit-backface-visibility: hidden;
    border-radius: 16px; border: 1px solid var(--cb-border-strong);
    padding: 14px 16px;
    display: flex; flex-direction: column; justify-content: space-between; gap: 10px;
    position: relative; overflow: hidden;
    transition: border-color 0.14s ease, box-shadow 0.14s ease;
  }
  .cb-fc-inner:hover .cb-fc-face {
    border-color: color-mix(in srgb, var(--cb-ink) 26%, var(--cb-paper));
  }
  .cb-fc-face.front {
    background: var(--cb-paper);
    box-shadow: 0 4px 18px rgba(17, 17, 19, 0.05);
  }
  .cb-fc-face.back {
    transform: rotateY(180deg);
    background: var(--cb-soft);
    box-shadow: 0 6px 22px rgba(17, 17, 19, 0.065);
  }
  .cb-fc-face::after {
    content: ""; position: absolute; inset: 0; pointer-events: none;
    background: linear-gradient(112deg, transparent 22%, rgba(255, 255, 255, 0.36) 48%, transparent 72%);
    opacity: 0; transform: translateX(-65%);
    transition: opacity 0.28s ease, transform 0.56s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .cb-fc-inner.is-flipped .cb-fc-face.back::after {
    opacity: 1; transform: translateX(65%);
  }
  @media (prefers-color-scheme: dark) {
    .cb-fc-face::after {
      background: linear-gradient(112deg, transparent 22%, rgba(255, 255, 255, 0.12) 48%, transparent 72%);
    }
    .cb-fc-face.front { box-shadow: 0 4px 18px rgba(0, 0, 0, 0.28); }
    .cb-fc-face.back { box-shadow: 0 6px 22px rgba(0, 0, 0, 0.34); }
  }
  .cb-fc-top {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    font-size: 10.5px; color: var(--cb-muted);
  }
  .cb-fc-tag {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 2px 7px; border-radius: 999px;
    background: var(--cb-list); color: var(--cb-muted);
    font-size: 10.5px; font-weight: 500;
  }
  .cb-fc-tag.saved { background: var(--cb-pub-soft); color: var(--cb-pub); }
  .cb-fc-tag.known { background: var(--cb-ok-bg); color: var(--cb-ok); }
  .cb-fc-center {
    flex: 1; display: flex; flex-direction: column;
    align-items: center; justify-content: center; text-align: center; gap: 8px;
    padding: 4px 0;
  }
  .cb-fc-word {
    font-size: 26px; font-weight: 700; letter-spacing: -0.02em;
    color: var(--cb-ink); line-height: 1.2; overflow-wrap: anywhere;
  }
  .cb-fc-ipa {
    font-size: 12.5px; color: var(--cb-muted);
    font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
  }
  .cb-fc-meaning {
    font-size: 15px; font-weight: 650; color: var(--cb-ink);
    line-height: 1.5; text-align: center;
  }
  .cb-fc-sentence {
    width: 100%; background: var(--cb-paper);
    border: 1px solid var(--cb-border); border-radius: 10px;
    padding: 9px 11px;
    font-family: var(--cb-font-reading);
    font-size: 12.5px; line-height: 1.65; color: var(--cb-ink-2);
    text-align: left; overflow-wrap: anywhere;
  }
  .cb-fc-hl {
    background: var(--cb-pub-soft); color: var(--cb-pub);
    font-weight: 600; padding: 0 3px; border-radius: 4px;
  }
  .cb-fc-cue {
    display: inline-flex; align-items: center; justify-content: center; gap: 5px;
    font-size: 11px; color: var(--cb-muted);
  }
  .cb-fc-stamp {
    position: absolute; top: 12px; left: 50%; transform: translateX(-50%);
    z-index: 4; pointer-events: none;
    display: inline-flex; align-items: center; gap: 4px;
    height: 24px; padding: 0 11px; border-radius: 999px;
    font-size: 11.5px; font-weight: 600;
    box-shadow: 0 4px 12px rgba(17, 17, 19, 0.12);
    animation: cb-fc-stamp-in 0.2s cubic-bezier(0.22, 1, 0.36, 1) both;
  }
  .cb-fc-stamp.saved { background: var(--cb-pub); color: #FFFFFF; }
  .cb-fc-stamp.known { background: var(--cb-ok); color: #FFFFFF; }
  @keyframes cb-fc-stamp-in {
    from { opacity: 0; transform: translate(-50%, 6px) scale(0.92); }
    to { opacity: 1; transform: translate(-50%, 0) scale(1); }
  }
  .cb-fc-actions {
    display: grid; grid-template-columns: repeat(3, 1fr); gap: 7px;
  }
  .cb-fc-actions button { height: 36px; }
  .cb-fc-actions button:active:not(:disabled) { opacity: 0.78; }
  .cb-fc-actions button:disabled { opacity: 0.72; cursor: default; }
  .cb-btn-pub.is-success { background: var(--cb-ok); color: #FFFFFF; }
  .cb-btn-pub.is-saved {
    background: var(--cb-pub-soft); color: var(--cb-pub);
    border: 1px solid color-mix(in srgb, var(--cb-pub) 28%, transparent);
  }
  .cb-btn-sec.is-known {
    background: var(--cb-ok-bg); color: var(--cb-ok);
    border-color: color-mix(in srgb, var(--cb-ok) 28%, transparent);
  }
  .cb-spinner-inv {
    display: inline-block; width: 12px; height: 12px; border-radius: 999px;
    border: 2px solid rgba(255, 255, 255, 0.38); border-top-color: #FFFFFF;
    animation: cb-spin 0.7s linear infinite;
  }
  .cb-fc-feedback {
    min-height: 20px; font-size: 11.5px; font-weight: 500;
    display: flex; align-items: center; justify-content: center; gap: 5px;
    color: var(--cb-muted);
  }
  .cb-fc-feedback.saved { color: var(--cb-pub); }
  .cb-fc-feedback.known { color: var(--cb-ok); }
  .cb-fc-feedback.error { color: var(--cb-err); }
  .cb-fc-keys {
    text-align: center; font-size: 10.5px; color: var(--cb-muted-2);
    letter-spacing: 0.01em;
  }
  .cb-progress { height: 4px; border-radius: 999px; background: var(--cb-card); overflow: hidden; }
  .cb-progress-bar { height: 100%; background: var(--cb-pub); transition: width 0.28s cubic-bezier(0.22, 1, 0.36, 1); }
  @media (prefers-reduced-motion: reduce) {
    .cb-fc-inner, .cb-fc-face::after, .cb-progress-bar { transition: none; }
    .cb-fc-stage.is-enter, .cb-fc-stage.is-leave-save, .cb-fc-stage.is-leave-known,
    .cb-fc-stage.is-leave-next, .cb-fc-stage.is-leave-prev, .cb-fc-stamp { animation: none; }
  }

  .cb-spinner {
    display: inline-block; width: 12px; height: 12px; border-radius: 999px;
    border: 2px solid var(--cb-border-strong); border-top-color: var(--cb-ink);
    animation: cb-spin 0.7s linear infinite;
  }
  @keyframes cb-spin { to { transform: rotate(360deg); } }
  .cb-foot-note { font-size: 11px; color: var(--cb-ok); font-weight: 500; text-align: center; }
  .cb-foot-note.err { color: var(--cb-err); }
  .cb-sec-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 12px; font-weight: 700; }
  .cb-list { margin: 0; padding-left: 17px; display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; }

  /* 自定义纯 CSS Tooltip（替代原生 title） */
  [data-tip] { position: relative; }
  [data-tip]::after {
    content: attr(data-tip) / ""; position: absolute; bottom: calc(100% + 5px); left: 50%;
    transform: translateX(-50%); padding: 3px 7px; border-radius: 6px;
    background: #18181B; color: #FFFFFF; font-size: 10.5px; font-weight: 500;
    white-space: nowrap; pointer-events: none; opacity: 0; transition: opacity 0.12s ease; z-index: 80;
  }
  [data-tip][data-tip-pos="bottom"]::after { bottom: auto; top: calc(100% + 5px); }
  [data-tip][data-tip-align="end"]::after { left: auto; right: 0; transform: none; }
  [data-tip]:hover::after { opacity: 1; }
  @media (prefers-color-scheme: dark) {
    [data-tip]::after { background: #27272A; color: #F4F4F5; border: 1px solid rgba(255,255,255,0.12); }
  }
  @media (max-width: 340px) {
    .cb-head { padding: 0 6px 0 8px; gap: 4px; }
    .cb-tab { padding: 0 7px; font-size: 11px; }
    .cb-icon-btn { width: 24px; height: 24px; }
  }
  ${READING_CONTROLS_CSS}
  ${READING_BODY_CSS}
`;
