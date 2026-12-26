/**
 * [INPUT]: depends on SipThemePalette from "./tokens"
 * [OUTPUT]: 无围栏文本在流式截尾后直接返回。exports AiArtifact types, parseMindMapMarkdown, splitAiArtifactSegments, buildMindMapPrompt, buildVisualArtifactPrompt, and self-contained offline WKWebView HTML renderers (buildArtifactCanvasHtml) for mindmap, mermaid (pele), infographic (@antv/infographic), svg, and interactive html artifacts
 * [POS]: Pure parsing and offline canvas HTML engine powering inline AI Artifact cards and fullscreen interactive Lightbox across Article, Media, and Book AI Q&A
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { SipThemePalette } from "./tokens";
import { parseVideoArtifactBlock, type AiVideoArtifactData } from "./videoArtifacts";
import { parseImageArtifactBlock, type AiImageArtifactData } from "./imageArtifacts";
import {
  normalizeSipUiKind,
  parseSipUiBlock,
  type SipUiAnchorValidator,
  type SipUiCard,
} from "./sipUi";
import { render as renderPeleMermaid } from "../vendor/pele.js";

export type AiArtifactKind =
  | "mindmap"
  | "mermaid"
  | "infographic"
  | "svg"
  | "html"
  | "video"
  | "image"
  | "sip-ui";

export interface AiArtifactCanvasOptions {
  mode?: "inline" | "modal";
}

export interface MindMapNode {
  id: string;
  text: string;
  depth: number;
  timeSec?: number;
  timeLabel?: string;
  children: MindMapNode[];
}

export interface AiArtifact {
  id: string;
  kind: AiArtifactKind;
  title: string;
  code: string;
  streaming: boolean;
  mindmap?: {
    root: MindMapNode;
    nodeCount: number;
    branchCount: number;
  };
  video?: AiVideoArtifactData;
  image?: AiImageArtifactData;
  mermaid?: {
    svg: string | null;
    diagramType?: string;
    error?: string;
  };
  sipUi?: SipUiCard;
  sipUiIndex?: number;
}

export type AiMessageSegment =
  | { kind: "text"; content: string }
  | { kind: "artifact"; artifact: AiArtifact };

export type AiArtifactPromptTarget = "article" | "media" | "book";

const TIME_TAG_RE = /\[(\d{1,2}:\d{2}(?::\d{2})?)\]/;

export function parseTimeLabelSeconds(label: string): number | undefined {
  const parts = label.trim().split(":").map((n) => Number.parseInt(n, 10));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return undefined;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return undefined;
}

function cleanNodeLabel(raw: string): { text: string; timeSec?: number; timeLabel?: string } {
  let text = raw
    .trim()
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  let timeSec: number | undefined;
  let timeLabel: string | undefined;
  const m = text.match(TIME_TAG_RE);
  if (m) {
    timeLabel = m[1];
    timeSec = parseTimeLabelSeconds(m[1]);
    text = text.replace(TIME_TAG_RE, "").trim();
  }
  text = text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return { text, timeSec, timeLabel };
}

/**
 * Parses Markdown outline (`#` headings and/or `-`/`*`/`1.` indented bullets) into a single-rooted tree.
 */
export function parseMindMapMarkdown(raw: string): {
  root: MindMapNode;
  nodeCount: number;
  branchCount: number;
} {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  interface RawEntry {
    level: number;
    text: string;
    timeSec?: number;
    timeLabel?: string;
  }
  const entries: RawEntry[] = [];
  let lastHeadingLevel = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      lastHeadingLevel = level;
      const cleaned = cleanNodeLabel(heading[2]);
      if (cleaned.text) {
        entries.push({ level, ...cleaned });
      }
      continue;
    }

    const bullet = line.match(/^(\s*)(?:[-*+]|\d+[.)])\s+(.+)$/);
    if (bullet) {
      const indentSpaces = bullet[1].replace(/\t/g, "  ").length;
      const indentLevel = Math.floor(indentSpaces / 2) + 1;
      const base = lastHeadingLevel > 0 ? lastHeadingLevel : 1;
      const cleaned = cleanNodeLabel(bullet[2]);
      if (cleaned.text) {
        entries.push({ level: base + indentLevel, ...cleaned });
      }
      continue;
    }

    // Plain fallback line when model starts without `#` on the very first line
    if (entries.length === 0) {
      const cleaned = cleanNodeLabel(trimmed);
      if (cleaned.text) {
        lastHeadingLevel = 1;
        entries.push({ level: 1, ...cleaned });
      }
    }
  }

  if (entries.length === 0) {
    return {
      root: { id: "n0", text: "思维导图", depth: 0, children: [] },
      nodeCount: 1,
      branchCount: 0,
    };
  }

  let seq = 0;
  const makeNode = (e: RawEntry, depth: number): MindMapNode => ({
    id: `n${seq++}`,
    text: e.text,
    depth,
    timeSec: e.timeSec,
    timeLabel: e.timeLabel,
    children: [],
  });

  // Determine if there is a single top-level root or multiple top-level headings
  const minLevel = Math.min(...entries.map((e) => e.level));
  const topCount = entries.filter((e) => e.level === minLevel).length;

  let root: MindMapNode;
  let startIdx = 0;
  if (topCount === 1 && entries[0].level === minLevel) {
    root = makeNode(entries[0], 0);
    startIdx = 1;
  } else {
    root = { id: `n${seq++}`, text: "核心脉络", depth: 0, children: [] };
  }

  const stack: Array<{ level: number; node: MindMapNode }> = [
    { level: startIdx === 1 ? entries[0].level : minLevel - 1, node: root },
  ];

  for (let i = startIdx; i < entries.length; i++) {
    const e = entries[i];
    while (stack.length > 1 && stack[stack.length - 1].level >= e.level) {
      stack.pop();
    }
    const parent = stack[stack.length - 1].node;
    const node = makeNode(e, parent.depth + 1);
    parent.children.push(node);
    stack.push({ level: e.level, node });
  }

  return {
    root,
    nodeCount: seq,
    branchCount: root.children.length,
  };
}

function isSubstantialHtmlArtifact(code: string, explicitArtifact: boolean): boolean {
  if (explicitArtifact) return true;
  const trimmed = code.trim();
  if (trimmed.length < 120) return false;
  return (
    /<!doctype\s+html/i.test(trimmed) ||
    /<html[\s>]/i.test(trimmed) ||
    /<style[\s>]/i.test(trimmed) ||
    /<svg[\s>]/i.test(trimmed) ||
    /<canvas[\s>]/i.test(trimmed) ||
    /<script[\s>]/i.test(trimmed)
  );
}

function extractHtmlOrSvgTitle(code: string, kind: "svg" | "html"): string {
  if (kind === "html") {
    const titleTag = code.match(/<title[^>]*>([^<]{1,80})<\/title>/i);
    if (titleTag?.[1]?.trim()) return titleTag[1].trim();
    const h1Tag = code.match(/<h[12][^>]*>([^<]{1,80})<\/h[12]>/i);
    if (h1Tag?.[1]?.trim()) return h1Tag[1].trim();
    return "交互图解";
  }
  const svgTitle = code.match(/<title[^>]*>([^<]{1,80})<\/title>/i);
  if (svgTitle?.[1]?.trim()) return svgTitle[1].trim();
  return "矢量图解";
}

/** Render a Mermaid diagram string synchronously into clean themed SVG using obsidianmd/pele. */
export function renderMermaidSvg(code: string): {
  svg: string | null;
  diagramType?: string;
  error?: string;
} {
  const trimmed = code.trim();
  if (!trimmed) return { svg: null };
  try {
    const res = renderPeleMermaid(trimmed);
    const svg = typeof res?.svg === "string" && res.svg.includes("<svg") ? res.svg : null;
    const typeMatch = svg?.match(/class="[^"]*\bpele-([a-zA-Z0-9_-]+)/);
    return {
      svg,
      diagramType: res?.type || typeMatch?.[1] || undefined,
    };
  } catch (e) {
    return {
      svg: null,
      error: String(e).replace(/^Error:\s*/, ""),
    };
  }
}

function extractMermaidTitle(code: string, diagramType?: string): string {
  const titleLine = code.match(/^\s*title\s+(.{1,60})$/im);
  if (titleLine?.[1]?.trim()) return titleLine[1].trim();
  const accTitle = code.match(/^\s*accTitle\s*:\s*(.{1,60})$/im);
  if (accTitle?.[1]?.trim()) return accTitle[1].trim();
  const labels: Record<string, string> = {
    flowchart: "流程图",
    sequence: "时序图",
    class: "类图",
    state: "状态图",
    er: "ER 关系图",
    gantt: "甘特图",
    mindmap: "思维导图",
    timeline: "时间线",
    pie: "饼图",
    quadrantChart: "四象限图",
    xychart: "趋势图表",
    kanban: "看板图",
    architecture: "架构图",
    c4: "C4 架构图",
    sankey: "桑基图",
    gitGraph: "分支图",
  };
  return diagramType && labels[diagramType] ? `Mermaid ${labels[diagramType]}` : "Mermaid 图表";
}

function extractInfographicTitle(code: string): string {
  const m = code.match(/^\s*title\s+(.{1,60})$/im);
  if (m?.[1]?.trim()) return m[1].trim().replace(/^["']|["']$/g, "");
  return "矢量信息图";
}

function buildArtifact(
  kind: AiArtifactKind,
  code: string,
  streaming: boolean,
  index: number,
  sipUiKindHint?: string,
  anchorValidator?: SipUiAnchorValidator
): AiArtifact {
  if (kind === "sip-ui") {
    const parsed = parseSipUiBlock(sipUiKindHint, code, streaming, index, anchorValidator);
    return {
      id: parsed.id,
      kind: "sip-ui",
      title: parsed.title,
      code: code.trim(),
      streaming,
      sipUi: parsed,
      sipUiIndex: index,
    };
  }
  if (kind === "mindmap") {
    const parsed = parseMindMapMarkdown(code);
    return {
      id: `artifact-mm-${index}`,
      kind: "mindmap",
      title: parsed.root.text || "思维导图",
      code: code.trim(),
      streaming,
      mindmap: parsed,
    };
  }
  if (kind === "mermaid") {
    const rendered = streaming ? { svg: null } : renderMermaidSvg(code);
    return {
      id: `artifact-mmd-${index}`,
      kind: "mermaid",
      title: extractMermaidTitle(code, rendered.diagramType),
      code: code.trim(),
      streaming,
      mermaid: rendered,
    };
  }
  if (kind === "infographic") {
    return {
      id: `artifact-info-${index}`,
      kind: "infographic",
      title: extractInfographicTitle(code),
      code: code.trim(),
      streaming,
    };
  }
  if (kind === "video") {
    const parsed = parseVideoArtifactBlock(code);
    return {
      id: parsed?.id || `artifact-vid-${index}`,
      kind: "video",
      title: parsed?.title || "AI 讲解视频",
      code: code.trim(),
      streaming,
      video: parsed ?? undefined,
    };
  }
  if (kind === "image") {
    const parsed = parseImageArtifactBlock(code);
    return {
      id: parsed?.id || `artifact-img-${index}`,
      kind: "image",
      title: parsed?.title || "AI 生成图解",
      code: code.trim(),
      streaming,
      image: parsed ?? undefined,
    };
  }
  return {
    id: `artifact-${kind}-${index}`,
    kind,
    title: extractHtmlOrSvgTitle(code, kind),
    code: code.trim(),
    streaming,
  };
}

/**
 * Upgrades plain-text ASCII directory/mindmap trees (`├──`, `└──`, `├─`, `└─`) into
 * valid Mermaid `mindmap` syntax so obsidianmd/pele renders them as crisp vector diagrams.
 */
export function tryConvertAsciiTreeToMermaidMindmap(code: string): string | null {
  const lines = code
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((l) => l.trim().length > 0 && !/^[│|\s]+$/.test(l));
  if (lines.length < 4) return null;
  const treeLines = lines.filter((l) => /[├└]─/.test(l));
  if (treeLines.length < 3) return null;

  const sanitizeLabel = (raw: string) =>
    raw
      .replace(/[()[\]{}]/g, (ch) =>
        ch === "(" ? "（" : ch === ")" ? "）" : ch === "[" ? "【" : ch === "]" ? "】" : " "
      )
      .replace(/\s+/g, " ")
      .trim();

  const out: string[] = ["mindmap"];
  let rootSet = false;
  for (const line of lines) {
    const branchMatch = line.match(/^([│|\s]*)[├└]─+ ?(.*)$/);
    if (!branchMatch) {
      if (!rootSet) {
        const rootText = sanitizeLabel(line);
        if (rootText) {
          out.push(`  root((${rootText}))`);
          rootSet = true;
        }
      }
      continue;
    }
    if (!rootSet) {
      out.push("  root((主题导图))");
      rootSet = true;
    }
    const prefix = branchMatch[1] ?? "";
    const depth = Math.max(1, Math.floor(prefix.length / 4) + 1);
    const label = sanitizeLabel(branchMatch[2] ?? "");
    if (!label) continue;
    out.push(`${"  ".repeat(depth + 1)}${label}`);
  }
  return out.length >= 4 ? out.join("\n") : null;
}

/**
 * Splits an AI Markdown response into normal text segments and interactive Artifact blocks
 * (`sip-ui`, `mindmap`, `markmap`, `mermaid`, `infographic`, `svg`, `artifact`, `html-artifact`, and rich visual `html` blocks).
 * Handles unclosed fences and trailing partial fence headers during live streaming without flashing raw source code.
 */
export function splitAiArtifactSegments(
  markdown: string,
  isStreaming = false,
  anchorValidator?: SipUiAnchorValidator
): AiMessageSegment[] {
  if (!markdown) return [];
  let src = markdown.replace(/\r\n/g, "\n");

  // Streaming fence-header holdback: conceal incomplete opening fence headers like ```` ```si ```` or ```` ```sip-ui ````
  if (isStreaming) {
    const lastNl = src.lastIndexOf("\n");
    const tail = src.slice(lastNl + 1);
    if (
      tail.length > 0 &&
      tail.length < 32 &&
      /^[ \t]{0,3}(?:`{1,3}|~{1,3})(?:[a-zA-Z0-9_:-]*(?:[ \t]+[a-zA-Z0-9_:-]*)?)?$/.test(tail)
    ) {
      const trimmedTail = tail.trimStart();
      if (
        trimmedTail === "`" ||
        trimmedTail === "``" ||
        trimmedTail === "```" ||
        trimmedTail === "~" ||
        trimmedTail === "~~" ||
        trimmedTail === "~~~" ||
        /^(`{3,}|~{3,})(?:s|si|sip|sip-|sip-u|sip-ui|m|mi|min|mind|mer|merm|in|inf|sv|ar|art|ht|htm)/i.test(
          trimmedTail
        )
      ) {
        src = src.slice(0, lastNl + 1);
      }
    }
  }

  if (!src.includes("```") && !src.includes("~~~")) {
    const content = src.trim();
    return content ? [{ kind: "text", content }] : [];
  }

  const segments: AiMessageSegment[] = [];
  const fenceOpenRe = /^([ \t]{0,3})(`{3,}|~{3,})([a-zA-Z0-9_:-]*)([^\n]*)\n/gm;

  let cursor = 0;
  let artifactIdx = 0;
  let sipUiIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceOpenRe.exec(src)) !== null) {
    const fenceStart = match.index;
    const fenceIndent = match[1] || "";
    const fenceToken = match[2] || "```";
    const fenceChar = fenceToken[0]!;
    const rawLang = (match[3] || "").toLowerCase();
    const meta = (match[4] || "").trim();
    const contentStart = fenceOpenRe.lastIndex;

    let kind: AiArtifactKind | null = null;
    let explicitArtifact = false;
    let sipUiKindHint: string | undefined;

    if (rawLang === "sip-ui" || rawLang.startsWith("sip-ui:") || rawLang.startsWith("sip-ui-")) {
      kind = "sip-ui";
      explicitArtifact = true;
      sipUiKindHint = rawLang === "sip-ui" ? meta : rawLang.slice("sip-ui:".length);
    } else if (
      rawLang === "sip-digest" ||
      rawLang === "sip-compare" ||
      rawLang === "sip-sequence" ||
      rawLang === "sip-recall" ||
      rawLang === "sip-lexicon" ||
      rawLang === "sip-quiz" ||
      rawLang === "sip-flashcards"
    ) {
      kind = "sip-ui";
      explicitArtifact = true;
      sipUiKindHint = normalizeSipUiKind(rawLang) ?? rawLang;
    } else if (rawLang === "sip-video") {
      kind = "video";
      explicitArtifact = true;
    } else if (rawLang === "sip-image") {
      kind = "image";
      explicitArtifact = true;
    } else if (rawLang === "mermaid") {
      kind = "mermaid";
      explicitArtifact = true;
    } else if (rawLang === "infographic" || rawLang === "antv-infographic") {
      kind = "infographic";
      explicitArtifact = true;
    } else if (rawLang === "mindmap" || rawLang === "markmap") {
      kind = "mindmap";
      explicitArtifact = true;
    } else if (rawLang === "svg") {
      kind = "svg";
      explicitArtifact = true;
    } else if (rawLang === "artifact" || rawLang === "html-artifact") {
      kind = "html";
      explicitArtifact = true;
    } else if (rawLang === "html") {
      kind = "html";
    }

    // Find matching closing fence (same char, length >= open token length)
    const escapedChar = fenceChar === "`" ? "`" : "~";
    const closeRe = new RegExp(
      `^[ \\t]{0,3}${escapedChar}{${fenceToken.length},}[ \\t]*$`,
      "gm"
    );
    closeRe.lastIndex = contentStart;
    const closeMatch = closeRe.exec(src);
    const closed = closeMatch !== null;
    const contentEnd = closed ? closeMatch.index : src.length;
    const blockEnd = closed ? closeMatch.index + closeMatch[0].length : src.length;
    let code = src.slice(contentStart, contentEnd);

    // Auto-upgrade plain/ASCII tree blocks (`├──`, `└──`) to Mermaid mindmap rendered via obsidianmd/pele
    if (
      !kind &&
      (!rawLang ||
        rawLang === "text" ||
        rawLang === "plaintext" ||
        rawLang === "txt" ||
        rawLang === "tree" ||
        rawLang === "ascii") &&
      (!isStreaming || closed)
    ) {
      const converted = tryConvertAsciiTreeToMermaidMindmap(code);
      if (converted) {
        kind = "mermaid";
        explicitArtifact = true;
        code = converted;
      }
    }

    if (!kind) {
      fenceOpenRe.lastIndex = blockEnd;
      continue;
    }

    // Validate plain `html` or `svg` blocks so tiny snippets remain normal code blocks
    const shouldRenderAsArtifact =
      kind === "sip-ui"
        ? true
        : kind === "video"
          ? !isStreaming || closed
            ? Boolean(parseVideoArtifactBlock(code))
            : true
          : kind === "image"
            ? !isStreaming || closed
              ? Boolean(parseImageArtifactBlock(code))
              : true
            : kind === "mindmap" || kind === "mermaid" || kind === "infographic"
              ? true
              : kind === "svg"
                ? isStreaming && !closed
                  ? true
                  : /<svg[\s>]/i.test(code)
                : isStreaming && !closed
                  ? explicitArtifact || /<!doctype|<html|<style|<div|<svg|<canvas/i.test(code)
                  : isSubstantialHtmlArtifact(code, explicitArtifact);

    if (!shouldRenderAsArtifact) {
      fenceOpenRe.lastIndex = blockEnd;
      continue;
    }

    if (fenceStart > cursor) {
      const before = src.slice(cursor, fenceStart).trim();
      if (before) segments.push({ kind: "text", content: before });
    }

    if (kind === "sip-ui") {
      const art = buildArtifact(
        kind,
        code,
        !closed && isStreaming,
        sipUiIdx,
        sipUiKindHint,
        anchorValidator
      );
      if (art.sipUi?.degraded && !isStreaming) {
        // Anti-Over-Carding: degrade sparse cards to clean plain Markdown prose
        segments.push({
          kind: "text",
          content: art.sipUi.fallbackMarkdown || `${fenceIndent}${code.trim()}`,
        });
      } else {
        segments.push({ kind: "artifact", artifact: art });
        sipUiIdx += 1;
      }
    } else {
      segments.push({
        kind: "artifact",
        artifact: buildArtifact(kind, code, !closed && isStreaming, artifactIdx++),
      });
    }

    cursor = blockEnd;
    fenceOpenRe.lastIndex = blockEnd;
  }

  if (cursor < src.length) {
    const rest = src.slice(cursor).trim();
    if (rest) segments.push({ kind: "text", content: rest });
  }

  return segments;
}

export function hasAiArtifacts(markdown: string, isStreaming = false): boolean {
  return splitAiArtifactSegments(markdown, isStreaming).some((s) => s.kind === "artifact");
}

export function buildMindMapPrompt(target: AiArtifactPromptTarget): string {
  if (target === "media") {
    return [
      "请把这期节目梳理成一张结构清晰的思维导图，严格使用 ```mindmap 代码块输出标准 Markdown 层级大纲：",
      "- 1 个 `#` 中心主题（不超过 18 字）",
      "- 3～6 个 `##` 核心议题分支",
      "- 每个分支下 2～4 个 `###` 关键观点、案例或金句（精炼到 10～24 字），可在句末标注大致原声时间如 `[12:34]`",
      "代码块之外可附 1 句简短总评，不要把大纲重复写两遍。",
    ].join("\n");
  }
  if (target === "book") {
    return [
      "请把当前章节/内容梳理成一张结构清晰的思维导图，严格使用 ```mindmap 代码块输出标准 Markdown 层级大纲：",
      "- 1 个 `#` 中心主题（不超过 18 字）",
      "- 3～6 个 `##` 核心脉络分支",
      "- 每个分支下 2～4 个 `###` 关键论点、人物/案例或精华结论（每条尽量控制在 24 字以内）",
      "代码块之外可附 1 句简短总评，不要把大纲重复写两遍。",
    ].join("\n");
  }
  return [
    "请把这篇文章梳理成一张结构清晰的思维导图，严格使用 ```mindmap 代码块输出标准 Markdown 层级大纲：",
    "- 1 个 `#` 中心主题（不超过 18 字）",
    "- 3～6 个 `##` 核心论点/模块分支",
    "- 每个分支下 2～4 个 `###` 关键事实、依据、案例或结论（每条尽量控制在 24 字以内）",
    "代码块之外可附 1 句简短总评，不要把大纲重复写两遍。",
  ].join("\n");
}

export function buildVisualArtifactPrompt(target: AiArtifactPromptTarget): string {
  const subject =
    target === "media" ? "这期节目" : target === "book" ? "当前章节内容" : "这篇文章";
  return [
    `请根据${subject}的核心逻辑、关键对比、时间线或数据，制作一张高颜值的交互式信息图解（Artifact）。`,
    "请严格使用单个 ```artifact 代码块输出完整自包含的 HTML（内联 CSS 与轻量原生 JS，不依赖任何外部 CDN）：",
    "- 使用温润的编辑出版风卡片排版，可使用 CSS 变量 `var(--sip-paper)`、`var(--sip-card)`、`var(--sip-border)`、`var(--sip-ink)`、`var(--sip-muted)`、`var(--sip-accent)` 自动适配亮/暗主题",
    "- 适合加入 1～2 个轻巧的交互（例如标签页切换对比、点击卡片展开细节、时间轴节点高亮或 3 题核心自测）",
    "- 禁止使用花哨渐变或无意义动画，保证文字清晰、层级分明、宽度自适应。",
    "代码块之外用 1 句话说明这张图解的看点即可。",
  ].join("\n");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeScriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

export interface AiArtifactFontConfig {
  /** User-selected font family name (e.g. "LXGW WenKai", "Noto Serif SC", "PingFang SC", or custom/system family) */
  fontFamily?: string;
  /** Optional served webfont URL from local bookServer (/fonts/custom/... or /fonts/system/...) */
  customFontName?: string;
  customFontUrl?: string;
}

const DEFAULT_ARTIFACT_FONT_FALLBACK =
  `"LXGW WenKai", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif`;

function resolveArtifactFontStack(font?: AiArtifactFontConfig): string {
  const chosen = (font?.fontFamily || "").trim();
  if (!chosen || chosen === "system" || chosen === "LXGW WenKai") {
    return DEFAULT_ARTIFACT_FONT_FALLBACK;
  }
  const safe = chosen.replace(/["\\]/g, "");
  return `"${safe}", ${DEFAULT_ARTIFACT_FONT_FALLBACK}`;
}

function buildFontLinks(bookServerBaseUrl?: string, font?: AiArtifactFontConfig): string {
  const base = bookServerBaseUrl ? bookServerBaseUrl.replace(/\/+$/, "") : "";
  const faces: string[] = [];
  if (base) {
    faces.push(
      `@font-face { font-family: "LXGW WenKai"; src: url("${base}/fonts/wenkai.ttf") format("truetype"); font-weight: 100 900; font-display: swap; }`,
      `@font-face { font-family: "Noto Serif SC"; src: url("${base}/fonts/notoserif.otf") format("opentype"); font-weight: 100 900; font-display: swap; }`,
      `@font-face { font-family: "Noto Sans SC"; src: url("${base}/fonts/notosans.otf") format("opentype"); font-weight: 100 900; font-display: swap; }`,
      `@font-face { font-family: "Zhuque Fangsong"; src: url("${base}/fonts/zhuque.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }`,
      `@font-face { font-family: "Smiley Sans"; src: url("${base}/fonts/smiley.ttf") format("truetype"); font-weight: 100 900; font-display: swap; }`
    );
  }
  if (font?.customFontName && font?.customFontUrl) {
    const safeName = font.customFontName.replace(/["\\]/g, "");
    faces.push(
      `@font-face { font-family: "${safeName}"; src: url("${font.customFontUrl}"); font-weight: 100 900; font-display: swap; }`
    );
  }
  const fontStack = resolveArtifactFontStack(font);
  return `
<style>
${faces.join("\n")}
:root {
  --sip-font-sans: ${fontStack};
}
</style>`;
}

/**
 * Builds a 100% offline, self-contained interactive MindMap HTML document for WKWebView.
 */
export function buildMindMapCanvasHtml(
  artifact: AiArtifact,
  palette: SipThemePalette,
  isDark: boolean,
  bookServerBaseUrl?: string,
  font?: AiArtifactFontConfig,
  options?: AiArtifactCanvasOptions
): string {
  const tree = artifact.mindmap?.root ?? parseMindMapMarkdown(artifact.code).root;
  const branchColors = isDark
    ? ["#F08C4B", "#52B788", "#68A6E8", "#E6B450", "#C586D6", "#4EC0C6"]
    : ["#D4631E", "#2D7A56", "#2E67A0", "#B07518", "#7E4B8E", "#237882"];
  const fontFamily = resolveArtifactFontStack(font);

  const payload = escapeScriptJson({
    tree,
    palette,
    isDark,
    branchColors,
    fontFamily,
    title: artifact.title,
  });

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(artifact.title)}</title>
${buildFontLinks(bookServerBaseUrl, font)}
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%; height: 100%; overflow: hidden;
    background: ${palette.paper};
    color: ${palette.ink};
    font-family: var(--sip-font-sans);
    user-select: none;
    -webkit-user-select: none;
  }
  #stage {
    width: 100%; height: 100%;
    cursor: grab;
    touch-action: none;
  }
  #stage.dragging { cursor: grabbing; }
  svg { width: 100%; height: 100%; display: block; }
  .node-card { cursor: pointer; }
  .collapse-btn { cursor: pointer; }
  .time-pill { cursor: pointer; }
</style>
</head>
<body>
<div id="stage"><svg id="svg" xmlns="http://www.w3.org/2000/svg"><g id="viewport"></g></svg></div>
<script>
(function() {
  const DATA = ${payload};
  const svg = document.getElementById("svg");
  const viewport = document.getElementById("viewport");
  const stage = document.getElementById("stage");

  function postHost(obj) {
    const raw = JSON.stringify(obj);
    try {
      if (window.nsh && typeof window.nsh.postMessage === "function") {
        window.nsh.postMessage(raw);
      } else if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nsh) {
        window.webkit.messageHandlers.nsh.postMessage(raw);
      }
    } catch (_) {}
  }

  const collapsed = new Set();
  let scale = 1, tx = 40, ty = 40;
  let dragging = false, sx = 0, sy = 0, stx = 0, sty = 0;
  let lastBounds = { minX: 0, minY: 0, maxX: 800, maxY: 500 };

  // Measure text width accurately via offscreen canvas
  const mCanvas = document.createElement("canvas");
  const mCtx = mCanvas.getContext("2d");

  function wrapLines(text, maxWidth, fontSize, fontWeight) {
    mCtx.font = fontWeight + " " + fontSize + "px " + DATA.fontFamily;
    const lines = [];
    let cur = "";
    for (const ch of Array.from(text)) {
      const next = cur + ch;
      if (cur && mCtx.measureText(next).width > maxWidth) {
        lines.push(cur);
        cur = ch;
      } else {
        cur = next;
      }
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [""];
  }

  function measureNode(node) {
    const isRoot = node.depth === 0;
    const isL1 = node.depth === 1;
    const fontSize = isRoot ? 18 : isL1 ? 14.5 : 13;
    const fontWeight = isRoot ? 700 : isL1 ? 600 : 400;
    const maxW = isRoot ? 240 : isL1 ? 230 : 280;
    const padX = isRoot ? 20 : isL1 ? 14 : 11;
    const padY = isRoot ? 12 : isL1 ? 8 : 6;
    const lineH = Math.round(fontSize * 1.48);
    const lines = wrapLines(node.text, maxW, fontSize, fontWeight);
    mCtx.font = fontWeight + " " + fontSize + "px " + DATA.fontFamily;
    let textW = 0;
    for (const l of lines) textW = Math.max(textW, mCtx.measureText(l).width);
    const timeExtra = node.timeLabel ? 52 : 0;
    const w = Math.ceil(Math.max(isRoot ? 96 : 64, textW + padX * 2 + timeExtra));
    const h = Math.ceil(lines.length * lineH + padY * 2);
    return { w, h, lines, fontSize, fontWeight, lineH, padX, padY };
  }

  function layoutTree(root) {
    const GAP_X = 56;
    const GAP_Y = 14;
    const nodes = [];
    const edges = [];

    function prep(node, branchIdx) {
      const m = measureNode(node);
      const isCol = collapsed.has(node.id);
      const kids = isCol ? [] : (node.children || []);
      const wrappedKids = kids.map((c, i) => prep(c, node.depth === 0 ? i : branchIdx));
      const subH = wrappedKids.length
        ? wrappedKids.reduce((acc, k) => acc + k.subH, 0) + GAP_Y * (wrappedKids.length - 1)
        : m.h;
      return {
        node,
        m,
        branchIdx: branchIdx < 0 ? 0 : branchIdx,
        isCol,
        totalKids: (node.children || []).length,
        kids: wrappedKids,
        subH: Math.max(m.h, subH),
        x: 0,
        y: 0,
      };
    }

    function assign(item, x, topY) {
      item.x = x;
      item.y = topY + (item.subH - item.m.h) / 2;
      nodes.push(item);
      if (item.kids.length) {
        const totalKidsH = item.kids.reduce((a, k) => a + k.subH, 0) + GAP_Y * (item.kids.length - 1);
        let curY = topY + (item.subH - totalKidsH) / 2;
        const childX = x + item.m.w + GAP_X;
        for (const k of item.kids) {
          assign(k, childX, curY);
          edges.push({ from: item, to: k, branchIdx: k.branchIdx });
          curY += k.subH + GAP_Y;
        }
      }
    }

    const laid = prep(root, -1);
    assign(laid, 0, 0);
    return { nodes, edges };
  }

  function svgEl(tag, attrs) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    if (attrs) {
      for (const k in attrs) el.setAttribute(k, String(attrs[k]));
    }
    return el;
  }

  function applyTransform() {
    viewport.setAttribute("transform", "translate(" + tx.toFixed(2) + "," + ty.toFixed(2) + ") scale(" + scale.toFixed(4) + ")");
    postHost({ type: "zoom", scale: Math.round(scale * 100) });
  }

  function fitView(animate) {
    const rect = stage.getBoundingClientRect();
    const w = Math.max(200, rect.width);
    const h = Math.max(160, rect.height);
    const bw = Math.max(100, lastBounds.maxX - lastBounds.minX);
    const bh = Math.max(80, lastBounds.maxY - lastBounds.minY);
    const pad = 48;
    scale = Math.min(1.25, Math.max(0.28, Math.min((w - pad * 2) / bw, (h - pad * 2) / bh)));
    tx = (w - bw * scale) / 2 - lastBounds.minX * scale;
    ty = (h - bh * scale) / 2 - lastBounds.minY * scale;
    applyTransform();
  }

  function render(shouldFit) {
    viewport.innerHTML = "";
    const { nodes, edges } = layoutTree(DATA.tree);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

    // Edges first
    for (const e of edges) {
      const color = DATA.branchColors[e.branchIdx % DATA.branchColors.length];
      const x1 = e.from.x + e.from.m.w;
      const y1 = e.from.y + e.from.m.h / 2;
      const x2 = e.to.x;
      const y2 = e.to.y + e.to.m.h / 2;
      const dx = (x2 - x1) * 0.52;
      const d = "M " + x1 + " " + y1 + " C " + (x1 + dx) + " " + y1 + ", " + (x2 - dx) + " " + y2 + ", " + x2 + " " + y2;
      viewport.appendChild(svgEl("path", {
        d,
        fill: "none",
        stroke: color,
        "stroke-width": e.from.node.depth === 0 ? 2.4 : 1.75,
        "stroke-opacity": DATA.isDark ? 0.72 : 0.62,
        "stroke-linecap": "round",
      }));
    }

    // Nodes
    for (const item of nodes) {
      const n = item.node;
      const m = item.m;
      const isRoot = n.depth === 0;
      const isL1 = n.depth === 1;
      const color = DATA.branchColors[item.branchIdx % DATA.branchColors.length];
      minX = Math.min(minX, item.x);
      minY = Math.min(minY, item.y);
      maxX = Math.max(maxX, item.x + m.w + 24);
      maxY = Math.max(maxY, item.y + m.h);

      const g = svgEl("g", { class: "node-card" });
      const rx = isRoot ? 14 : isL1 ? 10 : 8;
      const fill = isRoot
        ? DATA.palette.btnBg
        : isL1
          ? (DATA.isDark ? DATA.palette.card : DATA.palette.paper)
          : (DATA.isDark ? "rgba(255,255,255,0.035)" : "rgba(0,0,0,0.025)");
      const stroke = isRoot ? "none" : (isL1 ? color : DATA.palette.border);
      const strokeW = isRoot ? 0 : isL1 ? 1.5 : 1;

      g.appendChild(svgEl("rect", {
        x: item.x,
        y: item.y,
        width: m.w,
        height: m.h,
        rx,
        ry: rx,
        fill,
        stroke,
        "stroke-width": strokeW,
      }));

      // Text lines
      const textColor = isRoot ? DATA.palette.btnFg : DATA.palette.ink;
      const textEl = svgEl("text", {
        x: item.x + m.padX,
        y: item.y + m.padY + m.fontSize * 0.88,
        fill: textColor,
        "font-size": m.fontSize,
        "font-weight": m.fontWeight,
        "font-family": DATA.fontFamily,
      });
      m.lines.forEach((line, idx) => {
        const ts = svgEl("tspan", {
          x: item.x + m.padX,
          dy: idx === 0 ? 0 : m.lineH,
        });
        ts.textContent = line;
        textEl.appendChild(ts);
      });
      g.appendChild(textEl);

      // Optional podcast timestamp pill
      if (n.timeLabel && typeof n.timeSec === "number") {
        const pillW = 42, pillH = 18;
        const px = item.x + m.w - pillW - 8;
        const py = item.y + (m.h - pillH) / 2;
        const pg = svgEl("g", { class: "time-pill" });
        pg.appendChild(svgEl("rect", {
          x: px, y: py, width: pillW, height: pillH, rx: 9,
          fill: color, "fill-opacity": DATA.isDark ? 0.24 : 0.14,
        }));
        const pt = svgEl("text", {
          x: px + pillW / 2, y: py + 12.5,
          "text-anchor": "middle",
          fill: color,
          "font-size": 10.5,
          "font-weight": 600,
          "font-family": "ui-monospace, SFMono-Regular, Menlo, monospace",
        });
        pt.textContent = n.timeLabel;
        pg.appendChild(pt);
        pg.addEventListener("click", (ev) => {
          ev.stopPropagation();
          postHost({ type: "seek", seconds: n.timeSec, label: n.timeLabel });
        });
        g.appendChild(pg);
      }

      // Collapse / expand badge for nodes with children
      if (item.totalKids > 0 && !isRoot) {
        const cx = item.x + m.w + 11;
        const cy = item.y + m.h / 2;
        const cg = svgEl("g", { class: "collapse-btn" });
        cg.appendChild(svgEl("circle", {
          cx, cy, r: 9,
          fill: item.isCol ? color : DATA.palette.paper,
          stroke: color,
          "stroke-width": 1.4,
        }));
        const ct = svgEl("text", {
          x: cx, y: cy + 3.5,
          "text-anchor": "middle",
          fill: item.isCol ? "#FFFFFF" : color,
          "font-size": 10,
          "font-weight": 700,
          "font-family": "-apple-system, sans-serif",
        });
        ct.textContent = item.isCol ? ("+" + item.totalKids) : "−";
        cg.appendChild(ct);
        cg.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (collapsed.has(n.id)) collapsed.delete(n.id);
          else collapsed.add(n.id);
          render(false);
        });
        g.appendChild(cg);
      }

      g.addEventListener("click", () => {
        if (item.totalKids > 0 && !isRoot) {
          if (collapsed.has(n.id)) collapsed.delete(n.id);
          else collapsed.add(n.id);
          render(false);
        }
      });

      viewport.appendChild(g);
    }

    lastBounds = { minX: minX - 24, minY: minY - 24, maxX: maxX + 24, maxY: maxY + 24 };
    if (shouldFit) fitView(false);
  }

  function exportPng(ticket) {
    try {
      const pad = 48;
      const bw = Math.ceil(lastBounds.maxX - lastBounds.minX + pad * 2);
      const bh = Math.ceil(lastBounds.maxY - lastBounds.minY + pad * 2);
      const exportSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      exportSvg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      exportSvg.setAttribute("width", String(bw));
      exportSvg.setAttribute("height", String(bh));
      exportSvg.setAttribute("viewBox", (lastBounds.minX - pad) + " " + (lastBounds.minY - pad) + " " + bw + " " + bh);
      const bg = svgEl("rect", {
        x: lastBounds.minX - pad,
        y: lastBounds.minY - pad,
        width: bw,
        height: bh,
        fill: DATA.palette.paper,
      });
      exportSvg.appendChild(bg);
      const clone = viewport.cloneNode(true);
      clone.removeAttribute("transform");
      exportSvg.appendChild(clone);
      const serialized = new XMLSerializer().serializeToString(exportSvg);
      const svgBlob = new Blob([serialized], { type: "image/svg+xml;charset=utf-8" });
      const blobUrl = URL.createObjectURL(svgBlob);
      const img = new Image();
      img.onload = function() {
        const dpr = 2;
        const c = document.createElement("canvas");
        c.width = Math.min(4096, bw * dpr);
        c.height = Math.min(4096, bh * dpr);
        const ctx = c.getContext("2d");
        ctx.fillStyle = DATA.palette.paper;
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(blobUrl);
        postHost({ type: "png", ticket, dataUri: c.toDataURL("image/png"), width: c.width, height: c.height });
      };
      img.onerror = function() {
        URL.revokeObjectURL(blobUrl);
        postHost({ type: "error", ticket, message: "导出 PNG 失败" });
      };
      img.src = blobUrl;
    } catch (err) {
      postHost({ type: "error", ticket, message: String(err) });
    }
  }

  const INLINE_MODE = ${options?.mode === "inline" ? "true" : "false"};
  if (!INLINE_MODE) {
    // Pan & Wheel zoom (disabled in inline mode to prevent scroll capture)
    stage.addEventListener("pointerdown", (e) => {
      if (e.target.closest && (e.target.closest(".collapse-btn") || e.target.closest(".time-pill"))) return;
      dragging = true;
      stage.classList.add("dragging");
      sx = e.clientX; sy = e.clientY; stx = tx; sty = ty;
      stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      tx = stx + (e.clientX - sx);
      ty = sty + (e.clientY - sy);
      applyTransform();
    });
    stage.addEventListener("pointerup", () => {
      dragging = false;
      stage.classList.remove("dragging");
    });
    stage.addEventListener("dblclick", () => fitView(true));
    stage.addEventListener("wheel", (e) => {
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.1 : 0.91;
      const next = Math.min(3, Math.max(0.25, scale * factor));
      tx = mx - ((mx - tx) * next) / scale;
      ty = my - ((my - ty) * next) / scale;
      scale = next;
      applyTransform();
    }, { passive: false });
  }

  function collapseToDepth(node, maxDepth) {
    if (node.depth >= maxDepth && node.children && node.children.length > 0) {
      collapsed.add(node.id);
    } else if (node.children) {
      for (const c of node.children) collapseToDepth(c, maxDepth);
    }
  }

  window.addEventListener("message", (ev) => {
    let cmd;
    try { cmd = typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data; } catch { return; }
    if (!cmd || !cmd.type) return;
    if (cmd.type === "zoomIn") { scale = Math.min(3, scale * 1.2); applyTransform(); }
    else if (cmd.type === "zoomOut") { scale = Math.max(0.25, scale / 1.2); applyTransform(); }
    else if (cmd.type === "fit") { fitView(true); }
    else if (cmd.type === "expandAll") { collapsed.clear(); render(true); }
    else if (cmd.type === "collapseLeaves") { collapsed.clear(); collapseToDepth(DATA.tree, 1); render(true); }
    else if (cmd.type === "exportPng") { exportPng(cmd.ticket); }
  });

  window.addEventListener("resize", () => fitView(false));
  collapseToDepth(DATA.tree, 1);
  render(true);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => render(true)).catch(() => {});
  }
  postHost({ type: "ready" });
})();
</script>
</body>
</html>`;
}

/**
 * Builds an interactive pan/zoom/export WKWebView HTML wrapper for an AI-generated SVG artifact.
 */
export function buildSvgArtifactHtml(
  artifact: AiArtifact,
  palette: SipThemePalette,
  bookServerBaseUrl?: string,
  font?: AiArtifactFontConfig
): string {
  const safeSvg = artifact.code.replace(/<script[\s\S]*?<\/script>/gi, "");
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(artifact.title)}</title>
${buildFontLinks(bookServerBaseUrl, font)}
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%; height: 100%; overflow: hidden;
    background: ${palette.paper}; color: ${palette.ink};
    font-family: var(--sip-font-sans);
    display: flex; align-items: center; justify-content: center;
  }
  #stage {
    width: 100%; height: 100%; overflow: hidden;
    display: flex; align-items: center; justify-content: center;
    cursor: grab;
  }
  #stage.dragging { cursor: grabbing; }
  #wrap { transform-origin: center center; transition: transform 60ms linear; padding: 32px; }
  #wrap svg { max-width: 90vw; max-height: 82vh; height: auto; display: block; }
</style>
</head>
<body>
<div id="stage"><div id="wrap">${safeSvg}</div></div>
<script>
(function() {
  const stage = document.getElementById("stage");
  const wrap = document.getElementById("wrap");
  let scale = 1, tx = 0, ty = 0, dragging = false, sx = 0, sy = 0, stx = 0, sty = 0;
  function postHost(obj) {
    const raw = JSON.stringify(obj);
    try {
      if (window.nsh && window.nsh.postMessage) window.nsh.postMessage(raw);
      else if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nsh) window.webkit.messageHandlers.nsh.postMessage(raw);
    } catch (_) {}
  }
  function apply() {
    wrap.style.transform = "translate(" + tx + "px," + ty + "px) scale(" + scale + ")";
    postHost({ type: "zoom", scale: Math.round(scale * 100) });
  }
  stage.addEventListener("pointerdown", (e) => { dragging = true; stage.classList.add("dragging"); sx = e.clientX; sy = e.clientY; stx = tx; sty = ty; });
  stage.addEventListener("pointermove", (e) => { if (!dragging) return; tx = stx + (e.clientX - sx); ty = sty + (e.clientY - sy); apply(); });
  stage.addEventListener("pointerup", () => { dragging = false; stage.classList.remove("dragging"); });
  stage.addEventListener("wheel", (e) => { e.preventDefault(); scale = Math.min(3, Math.max(0.3, scale * (e.deltaY < 0 ? 1.1 : 0.91))); apply(); }, { passive: false });
  stage.addEventListener("dblclick", () => { scale = 1; tx = 0; ty = 0; apply(); });
  function exportPng(ticket) {
    const svg = wrap.querySelector("svg");
    if (!svg) return postHost({ type: "error", ticket, message: "未找到 SVG 内容" });
    const rect = svg.getBoundingClientRect();
    const w = Math.max(400, Math.ceil(rect.width * 2));
    const h = Math.max(300, Math.ceil(rect.height * 2));
    const clone = svg.cloneNode(true);
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const ctx = c.getContext("2d");
      ctx.fillStyle = ${JSON.stringify(palette.paper)};
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      postHost({ type: "png", ticket, dataUri: c.toDataURL("image/png"), width: w, height: h });
    };
    img.onerror = () => { URL.revokeObjectURL(url); postHost({ type: "error", ticket, message: "SVG 导出 PNG 失败" }); };
    img.src = url;
  }
  window.addEventListener("message", (ev) => {
    let cmd; try { cmd = typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data; } catch { return; }
    if (!cmd) return;
    if (cmd.type === "zoomIn") { scale = Math.min(3, scale * 1.2); apply(); }
    else if (cmd.type === "zoomOut") { scale = Math.max(0.3, scale / 1.2); apply(); }
    else if (cmd.type === "fit") { scale = 1; tx = 0; ty = 0; apply(); }
    else if (cmd.type === "exportPng") { exportPng(cmd.ticket); }
  });
  postHost({ type: "ready" });
})();
</script>
</body>
</html>`;
}

/**
 * Wraps an AI-generated interactive HTML Artifact with Sip theme tokens + LXGW WenKai font stack.
 */
export function buildHtmlArtifactHtml(
  artifact: AiArtifact,
  palette: SipThemePalette,
  isDark: boolean,
  bookServerBaseUrl?: string,
  font?: AiArtifactFontConfig
): string {
  const themeStyle = `
${buildFontLinks(bookServerBaseUrl, font)}
<style>
:root {
  --sip-paper: ${palette.paper};
  --sip-list: ${palette.list};
  --sip-card: ${palette.card};
  --sip-border: ${palette.border};
  --sip-ink: ${palette.ink};
  --sip-muted: ${palette.muted};
  --sip-accent: ${palette.accentDot};
  --sip-accent-text: ${palette.accentText};
  --sip-btn-bg: ${palette.btnBg};
  --sip-btn-fg: ${palette.btnFg};
  color-scheme: ${isDark ? "dark" : "light"};
}
html, body {
  background: var(--sip-paper);
  color: var(--sip-ink);
  font-family: var(--sip-font-sans);
  line-height: 1.65;
  margin: 0;
  padding: 20px;
}
</style>`;

  const raw = artifact.code.trim();
  if (/<head[\s>]/i.test(raw)) {
    return raw.replace(/<head([^>]*)>/i, `<head$1>${themeStyle}`);
  }
  if (/<html[\s>]/i.test(raw)) {
    return raw.replace(/<html([^>]*)>/i, `<html$1><head><meta charset="utf-8" />${themeStyle}</head>`);
  }
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(artifact.title)}</title>
${themeStyle}
</head>
<body>
${raw}
</body>
</html>`;
}

/**
 * Builds an interactive themed Mermaid canvas using obsidianmd/pele SVG output,
 * CSS variable theming synced with Sip's active light/dark palette, pan/zoom, and 2x PNG export.
 */
export function buildMermaidArtifactHtml(
  artifact: AiArtifact,
  palette: SipThemePalette,
  isDark: boolean,
  bookServerBaseUrl?: string,
  font?: AiArtifactFontConfig,
  options?: AiArtifactCanvasOptions
): string {
  const rendered = artifact.mermaid?.svg
    ? artifact.mermaid
    : renderMermaidSvg(artifact.code);
  const peleSeries = isDark
    ? ["#F08C4B", "#52B788", "#68A6E8", "#E6B450", "#C586D6", "#4EC0C6"]
    : ["#D4631E", "#2D7A56", "#2E67A0", "#B07518", "#7E4B8E", "#237882"];
  const peleThemeCss = `
.pele {
  --pele-bg: ${palette.paper};
  --pele-fg: ${palette.ink};
  --pele-muted: ${palette.muted};
  --pele-line: ${palette.ink};
  --pele-surface: ${palette.card};
  --pele-surface-alt: ${palette.list};
  --pele-border: ${palette.border};
  --pele-accent: ${palette.accentDot};
  --pele-series-1: ${peleSeries[0]};
  --pele-series-2: ${peleSeries[1]};
  --pele-series-3: ${peleSeries[2]};
  --pele-series-4: ${peleSeries[3]};
  --pele-series-5: ${peleSeries[4]};
  --pele-series-6: ${peleSeries[5]};
  --pele-font: var(--sip-font-sans);
  --pele-radius: 8px;
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
}`;
  const bodyContent = rendered.svg
    ? rendered.svg
    : `<div style="max-width:560px;padding:18px 20px;border-radius:12px;border:1px solid ${palette.border};background:${palette.card};color:${palette.ink};font-size:13px;line-height:1.6;">
         <div style="font-weight:600;margin-bottom:6px;">Mermaid 语法未能解析</div>
         <div style="color:${palette.muted};font-size:12px;margin-bottom:10px;">${escapeHtml(rendered.error || "请检查 Mermaid 图表语法")}</div>
         <pre style="margin:0;padding:10px;border-radius:8px;background:${palette.list};overflow:auto;font-size:11.5px;">${escapeHtml(artifact.code)}</pre>
       </div>`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(artifact.title)}</title>
${buildFontLinks(bookServerBaseUrl, font)}
<style>
* { box-sizing: border-box; }
html, body {
  margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
  background: ${palette.paper}; color: ${palette.ink};
  color-scheme: ${isDark ? "dark" : "light"};
  font-family: var(--sip-font-sans);
}
#stage {
  width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
  cursor: grab; user-select: none; padding: 20px;
}
#stage.dragging { cursor: grabbing; }
#wrap { transform-origin: center center; transition: transform 0.06s linear; width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
${peleThemeCss}
</style>
</head>
<body>
<div id="stage"><div id="wrap">${bodyContent}</div></div>
<script>
(function() {
  const stage = document.getElementById("stage");
  const wrap = document.getElementById("wrap");
  let scale = 1, tx = 0, ty = 0, dragging = false, sx = 0, sy = 0;
  function postHost(msg) {
    const raw = JSON.stringify(msg);
    try {
      if (window.nsh && window.nsh.postMessage) {
        window.nsh.postMessage(raw);
      } else if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nsh) {
        window.webkit.messageHandlers.nsh.postMessage(raw);
      } else if (window.parent !== window) {
        window.parent.postMessage(raw, "*");
      }
    } catch {}
  }
  function apply() {
    wrap.style.transform = "translate(" + tx + "px," + ty + "px) scale(" + scale + ")";
    postHost({ type: "zoom", zoom: Math.round(scale * 100) });
  }
  const INLINE_MODE = ${options?.mode === "inline" ? "true" : "false"};
  if (!INLINE_MODE) {
    stage.addEventListener("pointerdown", (e) => { dragging = true; sx = e.clientX - tx; sy = e.clientY - ty; stage.classList.add("dragging"); });
    window.addEventListener("pointermove", (e) => { if (!dragging) return; tx = e.clientX - sx; ty = e.clientY - sy; apply(); });
    window.addEventListener("pointerup", () => { dragging = false; stage.classList.remove("dragging"); });
    stage.addEventListener("wheel", (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      scale = Math.max(0.3, Math.min(3.5, scale * factor));
      apply();
    }, { passive: false });
  } else {
    stage.style.cursor = "pointer";
    stage.addEventListener("click", () => postHost({ type: "openFullscreen" }));
  }
  function exportPng(ticket) {
    const svg = wrap.querySelector("svg");
    if (!svg) return postHost({ type: "error", ticket, message: "未找到 Mermaid SVG 内容" });
    const rect = svg.getBoundingClientRect();
    const w = Math.max(480, Math.ceil(rect.width * 2));
    const h = Math.max(320, Math.ceil(rect.height * 2));
    const clone = svg.cloneNode(true);
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const styleEl = document.createElementNS("http://www.w3.org/2000/svg", "style");
    styleEl.textContent = ${JSON.stringify(peleThemeCss)};
    clone.insertBefore(styleEl, clone.firstChild);
    const blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const ctx = c.getContext("2d");
      ctx.fillStyle = ${JSON.stringify(palette.paper)};
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      postHost({ type: "png", ticket, dataUri: c.toDataURL("image/png"), width: w, height: h });
    };
    img.onerror = () => { URL.revokeObjectURL(url); postHost({ type: "error", ticket, message: "Mermaid 导出 PNG 失败" }); };
    img.src = url;
  }
  window.addEventListener("message", (ev) => {
    let cmd; try { cmd = typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data; } catch { return; }
    if (!cmd) return;
    if (cmd.type === "zoomIn") { scale = Math.min(3.5, scale * 1.2); apply(); }
    else if (cmd.type === "zoomOut") { scale = Math.max(0.3, scale / 1.2); apply(); }
    else if (cmd.type === "fit") { scale = 1; tx = 0; ty = 0; apply(); }
    else if (cmd.type === "exportPng") { exportPng(cmd.ticket); }
    else if (cmd.type === "theme" && cmd.palette) {
      const p = cmd.palette;
      document.body.style.background = p.paper;
      document.body.style.color = p.ink;
      document.documentElement.style.colorScheme = cmd.isDark ? "dark" : "light";
      const svgEl = wrap.querySelector(".pele");
      if (svgEl) {
        svgEl.style.setProperty("--pele-bg", p.paper);
        svgEl.style.setProperty("--pele-fg", p.ink);
        svgEl.style.setProperty("--pele-muted", p.muted);
        svgEl.style.setProperty("--pele-line", p.ink);
        svgEl.style.setProperty("--pele-surface", p.card);
        svgEl.style.setProperty("--pele-surface-alt", p.list);
        svgEl.style.setProperty("--pele-border", p.border);
        svgEl.style.setProperty("--pele-accent", p.accentDot);
        const series = cmd.isDark
          ? ["#F08C4B", "#52B788", "#68A6E8", "#E6B450", "#C586D6", "#4EC0C6"]
          : ["#D4631E", "#2D7A56", "#2E67A0", "#B07518", "#7E4B8E", "#237882"];
        series.forEach((c, idx) => svgEl.style.setProperty("--pele-series-" + (idx + 1), c));
      }
    }
  });
  postHost({ type: "ready" });
})();
</script>
</body>
</html>`;
}

/**
 * Builds an offline interactive AntV Infographic canvas loaded from BookAssetServer's
 * `/engine/infographic.min.js`, with Sip theme sync, pan/zoom, and 2x PNG export.
 */
export function buildInfographicArtifactHtml(
  artifact: AiArtifact,
  palette: SipThemePalette,
  isDark: boolean,
  bookServerBaseUrl?: string,
  font?: AiArtifactFontConfig,
  options?: AiArtifactCanvasOptions
): string {
  const scriptSrc = bookServerBaseUrl
    ? `${bookServerBaseUrl.replace(/\/$/, "")}/engine/infographic.min.js`
    : "";
  const dslJson = JSON.stringify(artifact.code);
  const paperJson = JSON.stringify(palette.paper);
  const themeName = isDark ? "dark" : "default";

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(artifact.title)}</title>
${buildFontLinks(bookServerBaseUrl, font)}
<style>
* { box-sizing: border-box; }
html, body {
  margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
  background: ${palette.paper}; color: ${palette.ink};
  color-scheme: ${isDark ? "dark" : "light"};
  font-family: var(--sip-font-sans);
}
#stage {
  width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
  cursor: grab; user-select: none; padding: 16px;
}
#stage.dragging { cursor: grabbing; }
#wrap {
  transform-origin: center center;
  transition: transform 0.06s linear;
  width: 100%; height: 100%;
  display: flex; align-items: center; justify-content: center;
}
#infographic-root {
  width: 100%; height: 100%;
  display: flex; align-items: center; justify-content: center;
}
#infographic-root svg {
  max-width: 100%; max-height: 100%; width: auto; height: auto;
}
#fallback {
  display: none; max-width: 560px; padding: 18px 20px; border-radius: 12px;
  border: 1px solid ${palette.border}; background: ${palette.card}; color: ${palette.ink};
  font-size: 13px; line-height: 1.6;
}
#fallback pre {
  margin: 10px 0 0; padding: 10px; border-radius: 8px;
  background: ${palette.list}; overflow: auto; font-size: 11.5px; max-height: 220px;
}
</style>
${scriptSrc ? `<script src="${scriptSrc}"></script>` : ""}
</head>
<body>
<div id="stage">
  <div id="wrap">
    <div id="infographic-root"></div>
    <div id="fallback">
      <div style="font-weight:600;margin-bottom:4px;">矢量信息图未能渲染</div>
      <div id="fallback-msg" style="color:${palette.muted};font-size:12px;"></div>
      <pre>${escapeHtml(artifact.code)}</pre>
    </div>
  </div>
</div>
<script>
(function() {
  const stage = document.getElementById("stage");
  const wrap = document.getElementById("wrap");
  const root = document.getElementById("infographic-root");
  const fallback = document.getElementById("fallback");
  const fallbackMsg = document.getElementById("fallback-msg");
  const DSL = ${dslJson};
  let scale = 1, tx = 0, ty = 0, dragging = false, sx = 0, sy = 0;

  function postHost(msg) {
    try {
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nsh) {
        window.webkit.messageHandlers.nsh.postMessage(JSON.stringify(msg));
      } else if (window.parent !== window) {
        window.parent.postMessage(JSON.stringify(msg), "*");
      }
    } catch {}
  }
  function showFallback(reason) {
    root.style.display = "none";
    fallback.style.display = "block";
    fallbackMsg.textContent = reason || "请检查 AntV Infographic DSL 语法";
  }
  function renderInfographic() {
    const lib = window.AntVInfographic;
    const Ctor = lib && (lib.Infographic || lib.default);
    if (!Ctor) {
      showFallback("本地离线信息图引擎尚未就绪，请放大或刷新重试");
      return;
    }
    try {
      const inst = new Ctor({
        container: "#infographic-root",
        width: "100%",
        height: "100%",
        theme: ${JSON.stringify(themeName)},
      });
      inst.render(DSL);
    } catch (e) {
      showFallback(String(e && e.message ? e.message : e));
    }
  }
  renderInfographic();

  function apply() {
    wrap.style.transform = "translate(" + tx + "px," + ty + "px) scale(" + scale + ")";
    postHost({ type: "zoom", zoom: Math.round(scale * 100) });
  }
  const INLINE_MODE = ${options?.mode === "inline" ? "true" : "false"};
  if (!INLINE_MODE) {
    stage.addEventListener("pointerdown", (e) => { dragging = true; sx = e.clientX - tx; sy = e.clientY - ty; stage.classList.add("dragging"); });
    window.addEventListener("pointermove", (e) => { if (!dragging) return; tx = e.clientX - sx; ty = e.clientY - sy; apply(); });
    window.addEventListener("pointerup", () => { dragging = false; stage.classList.remove("dragging"); });
    stage.addEventListener("dblclick", () => { scale = 1; tx = 0; ty = 0; apply(); });
    stage.addEventListener("wheel", (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      scale = Math.max(0.3, Math.min(3.5, scale * factor));
      apply();
    }, { passive: false });
  } else {
    stage.style.cursor = "pointer";
  }

  function exportPng(ticket) {
    const svg = root.querySelector("svg");
    if (!svg) return postHost({ type: "error", ticket, message: "未找到信息图 SVG 内容" });
    const rect = svg.getBoundingClientRect();
    const w = Math.max(640, Math.ceil(rect.width * 2));
    const h = Math.max(400, Math.ceil(rect.height * 2));
    const clone = svg.cloneNode(true);
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const ctx = c.getContext("2d");
      ctx.fillStyle = ${paperJson};
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      postHost({ type: "png", ticket, dataUri: c.toDataURL("image/png"), width: w, height: h });
    };
    img.onerror = () => { URL.revokeObjectURL(url); postHost({ type: "error", ticket, message: "信息图导出 PNG 失败" }); };
    img.src = url;
  }

  window.addEventListener("message", (ev) => {
    let cmd; try { cmd = typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data; } catch { return; }
    if (!cmd) return;
    if (cmd.type === "zoomIn") { scale = Math.min(3.5, scale * 1.2); apply(); }
    else if (cmd.type === "zoomOut") { scale = Math.max(0.3, scale / 1.2); apply(); }
    else if (cmd.type === "fit") { scale = 1; tx = 0; ty = 0; apply(); }
    else if (cmd.type === "exportPng") { exportPng(cmd.ticket); }
    else if (cmd.type === "theme" && cmd.palette) {
      document.body.style.background = cmd.palette.paper;
      document.body.style.color = cmd.palette.ink;
      document.documentElement.style.colorScheme = cmd.isDark ? "dark" : "light";
    }
  });
  postHost({ type: "ready" });
})();
</script>
</body>
</html>`;
}

export function buildArtifactCanvasHtml(
  artifact: AiArtifact,
  palette: SipThemePalette,
  isDark: boolean,
  bookServerBaseUrl?: string,
  font?: AiArtifactFontConfig,
  options?: AiArtifactCanvasOptions
): string {
  if (artifact.kind === "mindmap") {
    return buildMindMapCanvasHtml(artifact, palette, isDark, bookServerBaseUrl, font, options);
  }
  if (artifact.kind === "mermaid") {
    return buildMermaidArtifactHtml(artifact, palette, isDark, bookServerBaseUrl, font, options);
  }
  if (artifact.kind === "infographic") {
    return buildInfographicArtifactHtml(artifact, palette, isDark, bookServerBaseUrl, font, options);
  }
  if (artifact.kind === "svg") {
    return buildSvgArtifactHtml(artifact, palette, bookServerBaseUrl, font);
  }
  return buildHtmlArtifactHtml(artifact, palette, isDark, bookServerBaseUrl, font);
}
