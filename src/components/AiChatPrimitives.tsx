/**
 * [INPUT]: SIP_ACCENT 提供品牌橙。depends on nsh primitives (cleanup, computed, signal, Text, View), Clipboard from "nsh", Icons, SipSpinner, appStore.notify
 * [OUTPUT]: 公开问答工具菜单的无障碍名称和展开状态。视频模式从伴读输入框打开语言、联网和制作选项。回答操作栏可用当前音色朗读并停止回答，离开视图后继续后台播放。exports AiThinkingPill, AiQuestionNavRail, createChatAutoScroll, classifyRhythmStep, AiAnswerActionBar, AiSourceStack, AiComposerModeBar, AiFollowUpChips, parseImageCommand, detectImageIntent, extractAnswerSources, buildDiagramPromptFromAnswer
 * [POS]: Shared Designme.dev-inspired conversational AI primitives reused across ArticleReader, MediaCompanionPanel, and BookReaderInspector
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sipButtonTransition, sipPressStyle } from "../utils/motion";
import { SIP_ACCENT } from "../utils/tokens";
import { cleanup, Clipboard, computed, effect, keymap, Scroll, signal, Text, View, type ScrollEvent, type ViewRef } from "nsh";
import { Input } from "nsh/base";
import { escapeDismissTick, notify } from "../store/appStore";
import {
  BookMarked,
  Check,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Copy,
  Download,
  ImageIcon,
  Layers,
  MessageSquare,
  PenLine,
  Plus,
  RotateCcw,
  Send,
  Square,
  Trash2,
  Volume2,
  X,
  Zap,
  Ico,
} from "./Icons";
import { sipTts } from "../utils/ttsController";
import { resolveActiveTtsProfile } from "../utils/ttsCatalog";
import { extractAnswerSpeechSentences } from "../utils/ttsText";
import { setInlineTtsHost } from "../store/readAloud";
import { ChatModelPicker } from "./ChatModelPicker";
import { Popup, popupAnchor } from "./Popup";
import { QuickPromptsPopover } from "./QuickPromptsPopover";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";
import { summarizeBuiltInPrompt } from "./AiUserMessageBubble";
import {
  extractImageRatioFromText,
  IMAGE_ASPECT_RATIOS,
  IMAGE_STYLE_PRESETS,
  type ImageAspectRatio,
  type ImageStylePresetId,
} from "../utils/imageArtifacts";
import {
  filterSlashMenuItems,
  parseSlashMenuQuery,
  type QuickPromptScope,
  type SlashMenuItem,
} from "../utils/quickPrompts";

export type AiComposerMode = "ask" | "draw" | "video";
export type { ImageAspectRatio, ImageStylePresetId };

export interface AiSourceRef {
  id: string;
  label: string;
  target?: string;
}

/** Detect `/画图 ...`, `/生图 ...`, or `/draw ...` prefix in any Q&A composer. */
export function parseImageCommand(raw: string): string | null {
  const m = raw.trim().match(/^\/(?:画图|生图|配图|图解|draw|image|img)\s+([\s\S]+)$/i);
  return m?.[1]?.trim() || null;
}

export type ImageIntentResult =
  | { mode: "none" }
  | { mode: "direct"; prompt: string }
  | { mode: "with_answer"; promptHint: string };

const NON_IMAGE_GENERATION_OBJECTS =
  /(?:总结|摘要|大纲|提纲|标题|方案|代码|脚本|函数|列表|清单|表格|问题|提问|回答|文章|段落|报告|笔记|翻译|要点|观点|json|sql|csv|markdown|yaml|prompt|提示词|文案|邮件|周报|日报)/i;

const QUESTION_HOW_WHY_PREFIX =
  /^(?:为什么|为何|怎么|如何|怎样|能否|能不能|可不可以|是否|支不支持|请问为什么|请问怎么|请问如何|why\b|how\s+(?:to|do|does|can)\b)/i;

/**
 * Detect natural-language image generation intent in any Q&A input:
 * - `direct`: user explicitly wants an image right away (e.g. "生成一个小狗", "调用图片模型生成一个小狗", "画一张信息图")
 * - `with_answer`: user asks for text explanation + accompanying visual (e.g. "解释这个原理并配一张图")
 * - `none`: ordinary text Q&A
 */
export function detectImageIntent(raw: string): ImageIntentResult {
  const text = raw.trim();
  if (!text) return { mode: "none" };

  // 1. Explicit slash command always triggers direct image generation
  const slashPrompt = parseImageCommand(text);
  if (slashPrompt) return { mode: "direct", prompt: slashPrompt };

  // 2. Exclude meta-questions asking how/why about image generation
  if (QUESTION_HOW_WHY_PREFIX.test(text)) return { mode: "none" };

  // 3. Explicit "call image model ..." phrasing
  if (
    /(?:调用|使用|用)\s*(?:图片|生图|画图|图像|视觉|codex|seedream|即梦|gemini|openai).{0,8}(?:模型|工具|引擎)?.*(?:生成|画|绘制|出图|做)/i.test(
      text
    )
  ) {
    return { mode: "direct", prompt: text };
  }

  // 4. Combined text explanation + accompanying image request
  const asksWithVisual =
    /(?:并|并且|顺便|同时|然后|再|附带|顺手)\s*(?:帮我|给我)?\s*(?:配|画|生成|附|做)(?:一张|一幅|个|张)?(?:图|配图|图解|示意图|信息图|插图|插画|思维导图)/i.test(
      text
    ) || /(?:图文并茂|配图说明|画图解释|配一张图|画一张图解)/i.test(text);
  if (
    asksWithVisual &&
    /(?:解释|介绍|讲讲|分析|总结|梳理|说明|聊聊|什么是|原理|概念|核心)/i.test(text)
  ) {
    return { mode: "with_answer", promptHint: text };
  }

  // 5. Direct Chinese / English imperative image requests
  const directDrawVerb =
    /^(?:请|帮我|给我|麻烦|直接|试着)?\s*(?:画|绘制|生图|画图|作画|出图|配图)(?:一张|一幅|一个|一只|一条|一朵|一座|几张|张|幅|个|只)?\s*[\s\S]+$/i;
  if (directDrawVerb.test(text)) {
    return { mode: "direct", prompt: text };
  }

  const directGenerateImg =
    /^(?:请|帮我|给我|麻烦|直接)?\s*(?:生成|创作|制作|做)(?:(一张|一幅|一个|一只|一条|几张|多张|张|幅|个|只))?\s*([\s\S]+)$/i;
  const genMatch = text.match(directGenerateImg);
  if (genMatch && !/\b(?:svg|html|mermaid|infographic|code)\b|代码|矢量/i.test(text)) {
    const hasClassifier = Boolean(genMatch[1]);
    const obj = genMatch[2] ?? "";
    const mentionsVisual =
      /(?:图|画|照片|海报|封面|插画|插图|图标|头像|壁纸|信息图|图解|示意图|流程图|思维导图|配图|立绘|手绘|漫画|素描|水彩|油画)/i.test(
        obj
      );
    const isShortConcreteSubject =
      hasClassifier && obj.length <= 42 && !NON_IMAGE_GENERATION_OBJECTS.test(obj);
    if (mentionsVisual || isShortConcreteSubject) {
      return { mode: "direct", prompt: text };
    }
  }

  // "把这段/把这篇文章画成信息图/配图/示意图"
  if (
    /把[\s\S]{1,40}(?:画成|绘成|生成|转成|做成)(?:一张|一幅)?(?:图|配图|图解|信息图|示意图|插画|海报|封面|漫画)/i.test(
      text
    )
  ) {
    return { mode: "direct", prompt: text };
  }

  // English direct image generation
  if (
    /^(?:please\s+)?(?:draw|paint|sketch|illustrate|generate\s+(?:an?\s+)?(?:image|picture|photo|illustration|diagram|infographic|poster|cover|icon)|create\s+(?:an?\s+)?(?:image|picture|illustration|diagram|infographic))\b/i.test(
      text
    )
  ) {
    return { mode: "direct", prompt: text };
  }

  return { mode: "none" };
}

/** Build a crisp visual infographic prompt from an assistant's text answer. */
export function buildDiagramPromptFromAnswer(answer: string, title?: string): string {
  const clean = answer
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 700);
  const head = title?.trim() ? `主题：《${title.trim().slice(0, 48)}》。` : "";
  return `请将以下知识要点绘制成一张清晰、现代编辑杂志风的中文概念信息图（Infographic）：${head}使用温润浅米白底色、清晰的层级卡片与逻辑箭头、高对比度中文标题与要点关键词，避免杂乱背景。核心内容：${clean}`;
}

const CONTEXT_REF_RE =
  /(?:这篇|本文|文章|当前内容|这期|节目|播客|视频|这一章|本章|本书|这段|上述|上面|核心内容|核心逻辑|核心观点|要点|总结|框架|思维导图|信息图|图解|this article|this chapter|this episode|this book|the text)/i;

/**
 * Enrich an image generation prompt with the active article / media / book title & excerpt
 * whenever the user references the current reading context, so image engines (especially Codex CLI)
 * immediately generate an image instead of asking the user to paste the article text.
 */
export function enrichImagePromptWithContext(
  prompt: string,
  context?: { title?: string; body?: string; kindLabel?: string }
): string {
  const raw = prompt.trim();
  if (!raw || !context) return raw;
  if (!CONTEXT_REF_RE.test(raw)) return raw;
  const title = (context.title ?? "").trim().slice(0, 80);
  const plainBody = (context.body ?? "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1500);
  if (!title && !plainBody) return raw;
  const label = context.kindLabel || "当前阅读内容";
  const parts = [
    `请直接调用图片生成工具生成一张高清中文视觉图（不要反问用户索要材料，也不要只返回文字）。`,
    `用户要求：${raw}`,
  ];
  if (title) parts.push(`${label}标题：《${title}》`);
  if (plainBody) parts.push(`${label}核心正文摘录：${plainBody}`);
  return parts.join("\n\n");
}

export interface VerifiedSourceAnchor {
  key: string;
  page?: number | null;
  label?: string | null;
  quote: string;
}

/**
 * Split `<think>...</think>` reasoning trace from visible answer markdown (works during streaming too).
 * Copying/saving notes should always use `body` so internal reasoning never pollutes notes.
 */
export function splitThinkingAndBody(raw: string): {
  thinking: string;
  body: string;
  thinkingActive: boolean;
} {
  if (!raw) return { thinking: "", body: "", thinkingActive: false };
  const openIdx = raw.indexOf("<think>");
  if (openIdx === -1) return { thinking: "", body: raw, thinkingActive: false };
  const closeIdx = raw.indexOf("</think>", openIdx + 7);
  if (closeIdx === -1) {
    return {
      thinking: raw.slice(openIdx + 7).trim(),
      body: raw.slice(0, openIdx).trim(),
      thinkingActive: true,
    };
  }
  const thinking = raw.slice(openIdx + 7, closeIdx).trim();
  const body = (raw.slice(0, openIdx) + raw.slice(closeIdx + 8)).trim();
  return { thinking, body, thinkingActive: false };
}

/** Client-side mirror of book_ai.rs `build_grounded_context` for live streaming `[S1]` clickable citations. */
export function buildClientGroundedSources(
  rawContext: string,
  defaultPage?: number | null
): VerifiedSourceAnchor[] {
  const trimmed = (rawContext || "").trim();
  if (!trimmed) return [];
  const out: VerifiedSourceAnchor[] = [];
  let curPage: number | null = defaultPage ?? null;
  for (const rawBlock of trimmed.split("\n\n")) {
    const block = rawBlock.trim();
    if (!block) continue;
    const firstLine = block.split("\n")[0]?.trim() || "";
    const zhMatch = /第\s*(\d+)\s*页/.exec(firstLine);
    const enMatch = /^\[?Page\s+(\d+)/i.exec(firstLine);
    let body = block;
    if (zhMatch) {
      curPage = Number(zhMatch[1]);
      body = block.split("\n").slice(1).join("\n").trim();
      if (!body) continue;
    } else if (enMatch) {
      curPage = Number(enMatch[1]);
      body = block.split("\n").slice(1).join("\n").trim();
      if (!body) continue;
    }
    const key = `S${out.length + 1}`;
    out.push({
      key,
      page: curPage,
      label: curPage ? `第 ${curPage} 页` : null,
      quote: body.slice(0, 180),
    });
    if (out.length >= 48) break;
  }
  return out;
}

/** Extract markdown links and verified `[S1]` source citations from an answer for the collapsible SourceStack pill. */
export function extractAnswerSources(
  markdown: string,
  verifiedSources?: VerifiedSourceAnchor[]
): AiSourceRef[] {
  const out: AiSourceRef[] = [];
  const seen = new Set<string>();

  // 1. Verified `[S1]` source citations (anti-hallucination: only keys present in verifiedSources are clickable)
  if (verifiedSources && verifiedSources.length > 0) {
    const byKey = new Map(verifiedSources.map((s) => [s.key, s]));
    const citeRe = /\[(S\d{1,2})\]/g;
    let cm: RegExpExecArray | null;
    while ((cm = citeRe.exec(markdown)) !== null) {
      const key = cm[1]!;
      const hit = byKey.get(key);
      if (!hit || seen.has(`cite:${key}`)) continue;
      seen.add(`cite:${key}`);
      const preview = hit.quote.replace(/\s+/g, " ").slice(0, 42);
      const label = hit.label ? `[${key}] ${hit.label} · ${preview}` : `[${key}] ${preview}`;
      const target = JSON.stringify({
        kind: "book-citation",
        key,
        page: hit.page ?? undefined,
        quote: hit.quote,
      });
      out.push({ id: `cite-${key}`, label, target });
      if (out.length >= 12) break;
    }
  }

  // 2. Standard markdown links
  const linkRe = /\[([^\]]{1,48})\]\(([^)\s]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(markdown)) !== null) {
    const label = m[1]!.trim();
    const target = m[2]!.trim();
    if (!label || target.startsWith("file://") || /\.(png|jpe?g|webp|gif)(\?|$)/i.test(target)) {
      continue;
    }
    const key = `${label}|${target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: `src-${out.length + 1}`, label, target });
    if (out.length >= 12) break;
  }
  return out;
}

export type RhythmStepKind = "think" | "read" | "run" | "write" | "error";

export interface RhythmStepMeta {
  kind: RhythmStepKind;
  height: number;
  label: string;
}

/**
 * Classifies a work-trail step into Cindy-style Work Rhythm Bar visual weights:
 * think (4px) · read (7px) · run (10px) · write (13px) · error (crimson, preserves weight).
 */
export function classifyRhythmStep(step: string): RhythmStepMeta {
  const s = step.trim();
  if (/(?:失败|错误|报错|超时|不可用|error|failed|timeout)/i.test(s)) {
    return { kind: "error", height: 10, label: "异常" };
  }
  if (/(?:生成|绘制|写入|排版|合成|输出|导出|构建|渲染|draw|render|write|generate)/i.test(s)) {
    return { kind: "write", height: 13, label: "生成" };
  }
  if (/(?:执行|调用|翻译|转写|检索|搜索|抓取|请求|连接|run|fetch|search|translate)/i.test(s)) {
    return { kind: "run", height: 10, label: "执行" };
  }
  if (/(?:读取|加载|解析|查看|提取|上下文|正文|字幕|read|load|parse|inspect)/i.test(s)) {
    return { kind: "read", height: 7, label: "查看" };
  }
  return { kind: "think", height: 4, label: "思考" };
}

function rhythmBarColor(kind: RhythmStepKind): string {
  switch (kind) {
    case "error":
      return "#DC2626";
    case "write":
      return SIP_ACCENT.mark;
    case "run":
      return "rgba(120,120,128,0.82)";
    case "read":
      return "rgba(120,120,128,0.52)";
    case "think":
    default:
      return "rgba(120,120,128,0.32)";
  }
}

/** Live Thinking / Status Pill with tabular elapsed timer & expandable step trail. */
export function AiThinkingPill(props: {
  label: () => string;
  steps?: () => string[];
}) {
  const startedAt = Date.now();
  const elapsedSec = signal(0);
  const expanded = signal(false);

  const timer = setInterval(() => {
    elapsedSec.set(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
  }, 500);
  cleanup(() => clearInterval(timer));

  const stepList = computed(() => props.steps?.() ?? []);

  return (
    <View class="self-start rounded-2xl border border-border bg-card px-3.5 py-2.5 gap-1.5 max-w-[92%]">
      <View
        onPress={() => {
          if (stepList().length > 0) expanded.update((v) => !v);
        }}
        role={stepList().length > 0 ? "button" : undefined}
        style={{ cursor: stepList().length > 0 ? "pointer" : "default" }}
        class="flex-row items-center gap-2"
      >
        <SipSpinner size={13} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.2)" />
        <Text class="text-[12px] font-medium text-foreground">{props.label()}</Text>
        <Text
          class="text-[11px] text-muted-foreground"
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {elapsedSec()}s
        </Text>
        <If when={stepList().length > 0}>
          <Ico
            icon={expanded() ? ChevronUp : ChevronDown}
            size={12}
            class="text-muted-foreground"
          />
        </If>
      </View>
      <If when={expanded() && stepList().length > 0}>
        <View class="pt-1.5 border-t border-border gap-1">
          <Each of={stepList()}>
            {(step) => {
              const meta = () => classifyRhythmStep(step());
              return (
                <View class="flex-row items-center gap-1.5">
                  <View
                    class="rounded-full shrink-0"
                    style={{
                      width: 4,
                      height: 4,
                      backgroundColor: rhythmBarColor(meta().kind),
                    }}
                  />
                  <Text class="text-[11px] text-muted-foreground flex-1">{step()}</Text>
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}

export interface AiNavQuestionItem {
  index: number;
  label: string;
}

/**
 * Compact multi-turn Question Navigation Rail inspired by Cindy's MessageNavRail:
 * appears unobtrusively when a Q&A session has >= 2 user turns, allowing instant jump to any question.
 */
export function AiQuestionNavRail(props: {
  items: () => AiNavQuestionItem[];
  activeIndex?: () => number | null;
  onJump: (turnIndex: number) => void;
}) {
  return (
    <If when={props.items().length >= 2}>
      <View
        testID="ai-question-nav-rail"
        class="flex-row items-center gap-1.5 px-3 py-1.5 border-b border-border/60 bg-sidebar/40 shrink-0"
      >
        <Text class="text-[10.5px] font-medium text-muted-foreground shrink-0">
          提问导航
        </Text>
        <Scroll horizontal class="flex-1" contentClass="flex-row items-center gap-1">
          <Each of={props.items()}>
            {(item, pos) => {
              const active = () => props.activeIndex?.() === item().index;
              const preview = () => {
                const raw = item().label;
                const preset = summarizeBuiltInPrompt(raw);
                const clean = (preset ? preset.label : raw).replace(/\s+/g, " ").trim();
                return clean.length > 42 ? `${clean.slice(0, 42)}…` : clean;
              };
              return (
                <View
                  role="button"
                  onPress={() => props.onJump(item().index)}
                  style={{ cursor: "pointer" }}
                  class={
                    active()
                      ? "h-5 px-2 rounded-full bg-sip-dot/12 border border-sip-dot/25 items-center justify-center active:opacity-75"
                      : "h-5 px-2 rounded-full bg-muted/70 border border-transparent hover:bg-accent items-center justify-center active:opacity-75"
                  }
                >
                  <SipTooltip label={() => `Q${pos() + 1} · ${preview()}`} placement="bottom" />
                  <Text
                    class={
                      active()
                        ? "text-[10.5px] font-semibold text-sip-accent"
                        : "text-[10.5px] font-medium text-muted-foreground"
                    }
                    style={{ fontVariant: ["tabular-nums"] }}
                  >
                    Q{pos() + 1}
                  </Text>
                </View>
              );
            }}
          </Each>
        </Scroll>
      </View>
    </If>
  );
}

export interface ChatAutoScrollController {
  bottomRef: (r: ViewRef | null) => void;
  onScroll: (e: ScrollEvent) => void;
  onScrollDragStart: () => void;
  scrollToBottom: (animated?: boolean, settle?: boolean) => void;
  followIfPinned: (animated?: boolean) => void;
  pauseForJump: () => void;
  dispose: () => void;
}

/**
 * Keeps an AI chat `<Scroll>` pinned to its latest message at the bottom when
 * opening the drawer, switching sessions, asking about a selection, or streaming,
 * while immediately yielding control when the user scrolls up or jumps via Q1..Qn.
 */
export function createChatAutoScroll(): ChatAutoScrollController {
  let bottomEl: ViewRef | null = null;
  let settleTimer1: ReturnType<typeof setTimeout> | null = null;
  let settleTimer2: ReturnType<typeof setTimeout> | null = null;
  let pinned = true;
  let ignoreScrollUntil = 0;

  function clearTimers() {
    if (settleTimer1) {
      clearTimeout(settleTimer1);
      settleTimer1 = null;
    }
    if (settleTimer2) {
      clearTimeout(settleTimer2);
      settleTimer2 = null;
    }
  }

  function revealBottom(animated: boolean) {
    if (!bottomEl) return;
    ignoreScrollUntil = Date.now() + (animated ? 220 : 120);
    bottomEl.reveal({ vertical: "end", animated });
  }

  function scrollToBottom(animated = false, settle = false) {
    pinned = true;
    clearTimers();
    revealBottom(animated);
    if (settle) {
      settleTimer1 = setTimeout(() => {
        settleTimer1 = null;
        if (pinned) revealBottom(false);
      }, 90);
      settleTimer2 = setTimeout(() => {
        settleTimer2 = null;
        if (pinned) revealBottom(false);
      }, 240);
    }
  }

  return {
    bottomRef(r) {
      bottomEl = r;
      if (r) scrollToBottom(false, true);
    },
    onScroll(e) {
      if (Date.now() < ignoreScrollUntil) return;
      const dist = e.contentSize.height - (e.offset.y + e.size.height);
      pinned = dist <= 72;
    },
    onScrollDragStart() {
      clearTimers();
      ignoreScrollUntil = 0;
    },
    scrollToBottom,
    followIfPinned(animated = false) {
      if (pinned) revealBottom(animated);
    },
    pauseForJump() {
      pinned = false;
      clearTimers();
    },
    dispose() {
      clearTimers();
      bottomEl = null;
    },
  };
}

/** Collapsible Trace panel for `<think>` reasoning process (expanded while thinking, auto-folded once answer lands). */
export function AiReasoningTrace(props: {
  thinking: () => string;
  active?: () => boolean;
}) {
  const manualToggle = signal<boolean | null>(null);
  const isOpen = () => {
    const manual = manualToggle();
    if (manual !== null) return manual;
    return Boolean(props.active?.());
  };
  return (
    <If when={props.thinking().length > 0}>
      <View class="gap-1 pb-1">
        <View
          onPress={() => manualToggle.set(!isOpen())}
          role="button"
          style={{ cursor: "pointer" }}
          class="self-start flex-row items-center gap-1.5 rounded-full border border-border bg-sidebar hover:bg-accent px-2.5 py-0.5 active:opacity-75"
        >
          <Ico icon={Layers} size={10} class="text-muted-foreground" />
          <Text class="text-[10.5px] font-medium text-muted-foreground">
            {props.active?.()
              ? `正在推理… · ${props.thinking().length} 字`
              : `推理过程 · ${props.thinking().length} 字`}
          </Text>
          <Ico
            icon={isOpen() ? ChevronUp : ChevronDown}
            size={10}
            class="text-muted-foreground"
          />
        </View>
        <If when={isOpen()}>
          <View class="rounded-xl border border-border bg-sidebar p-2.5">
            <Text class="text-[11.5px] leading-[18px] text-muted-foreground">
              {props.thinking()}
            </Text>
          </View>
        </If>
      </View>
    </If>
  );
}

/** Designme.dev-style collapsible Source Stack pill for citations / timestamps. */
export function AiSourceStack(props: {
  sources: () => AiSourceRef[];
  onOpenSource?: (target: string) => void;
}) {
  const open = signal(false);
  return (
    <If when={props.sources().length > 0}>
      <View class="gap-1.5 pt-1">
        <View
          onPress={() => open.update((v) => !v)}
          role="button"
          style={{ cursor: "pointer" }}
          class="self-start flex-row items-center gap-1.5 rounded-full border border-border bg-sidebar hover:bg-accent px-2.5 py-0.5 active:opacity-75"
        >
          <Ico icon={Layers} size={10} class="text-muted-foreground" />
          <Text class="text-[10.5px] font-medium text-muted-foreground">
            {props.sources().length} 处来源引用
          </Text>
          <Ico
            icon={open() ? ChevronUp : ChevronDown}
            size={10}
            class="text-muted-foreground"
          />
        </View>
        <If when={open()}>
          <View class="rounded-xl border border-border bg-sidebar p-2 gap-1">
            <Each of={props.sources()}>
              {(src) => (
                <View
                  onPress={() => {
                    const t = src().target;
                    if (t && props.onOpenSource) props.onOpenSource(t);
                  }}
                  role={src().target && props.onOpenSource ? "button" : undefined}
                  style={{ cursor: src().target && props.onOpenSource ? "pointer" : "default" }}
                  class="flex-row items-center justify-between gap-2 rounded-lg px-2 py-1 hover:bg-accent"
                >
                  <Text class="flex-1 min-w-0 line-clamp-1 text-[11px] text-foreground">
                    {src().label}
                  </Text>
                  <If when={Boolean(src().target)}>
                    <Text class="text-[10px] font-mono text-muted-foreground">
                      定位
                    </Text>
                  </If>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>
    </If>
  );
}

/** Designme.dev-style unified Answer Action Bar (Copy, Draw Diagram, Regenerate, Save Note). */
let answerTtsSeq = 0;

export function AiAnswerActionBar(props: {
  modelLabel?: () => string;
  content: () => string;
  drawing?: () => boolean;
  imageRatio?: () => ImageAspectRatio;
  onDrawDiagram?: (overrideRatio?: ImageAspectRatio) => void;
  videoGenerating?: () => boolean;
  suggestVideo?: () => boolean;
  onGenerateVideo?: () => void;
  onRegenerate?: () => void;
  onSaveNote?: () => void;
}) {
  const copied = signal(false);
  const ratioAnchor = popupAnchor();
  const ratioMenuOpen = signal(false);
  let lastEscBar = escapeDismissTick();

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscBar) {
      lastEscBar = t;
      ratioMenuOpen.set(false);
    }
  });

  const ttsOwner = `ai-answer:${++answerTtsSeq}`;
  const ttsState = () => (sipTts.isOwner(ttsOwner) ? sipTts.state() : "idle");
  const ttsActive = () => ["loading", "playing", "paused"].includes(ttsState());
  let reportedTtsError = false;
  effect(() => {
    if (ttsState() !== "error") {
      reportedTtsError = false;
      return;
    }
    if (reportedTtsError) return;
    reportedTtsError = true;
    notify(`朗读失败：${sipTts.error() || "语音合成不可用"}`);
  });
  // 回答离开视图后朗读继续在后台播放，由全局迷你朗读条接管控制。
  setInlineTtsHost(ttsOwner, true);
  cleanup(() => setInlineTtsHost(ttsOwner, false));

  function handleReadAloud() {
    if (ttsActive()) {
      sipTts.stop(ttsOwner);
      return;
    }
    const profile = resolveActiveTtsProfile();
    const sentences = extractAnswerSpeechSentences(props.content(), profile.engine);
    if (!sentences.length) {
      notify("这条回答没有可朗读的文字");
      return;
    }
    sipTts.start({ ownerId: ttsOwner, items: sentences.map((text) => ({ text })), profile });
  }

  function handleCopy() {
    void Clipboard.write({ text: props.content() });
    copied.set(true);
    notify("已复制回答内容");
    setTimeout(() => copied.set(false), 1600);
  }

  return (
    <View class="flex-row items-center justify-between gap-2 pt-1.5 border-t border-border">
      <Text class="text-[10px] font-mono text-muted-foreground line-clamp-1 flex-1 min-w-0">
        {props.modelLabel?.() || "AI"}
      </Text>
      <View class="flex-row items-center gap-1" style={{ flexShrink: 0 }}>
        <If when={Boolean(props.onDrawDiagram)}>
          <View class="flex-row items-center">
            <View
              onPress={() => {
                if (!props.drawing?.()) props.onDrawDiagram?.();
              }}
              role="button"
              style={{ cursor: props.drawing?.() ? "default" : "pointer", opacity: props.drawing?.() ? 0.65 : 1 }}
              class="flex-row items-center gap-1 rounded-l px-1.5 py-0.5 hover:bg-accent active:opacity-75"
            >
              <If
                when={Boolean(props.drawing?.())}
                else={<Ico icon={ImageIcon} size={10} class={SIP_ACCENT.icon} />}
              >
                <SipSpinner size={10} color={SIP_ACCENT.mark} />
              </If>
              <Text class="text-[10px] text-muted-foreground">
                {props.drawing?.()
                  ? "绘图中…"
                  : props.imageRatio
                    ? `画图解 · ${props.imageRatio()}`
                    : "画成图解"}
              </Text>
            </View>
            <If when={Boolean(props.imageRatio) && !props.drawing?.()}>
              <View class="relative">
                <View
                  ref={ratioAnchor.ref}
                  onPress={() => ratioMenuOpen.update((v) => !v)}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="rounded-r px-1 py-0.5 hover:bg-accent active:opacity-75 items-center justify-center"
                >
                  <SipTooltip label="选择图解宽高比并立即生成" />
                  <Ico icon={ChevronDown} size={9.5} class="text-muted-foreground" />
                </View>
                <If when={ratioMenuOpen()}>
                  <Popup anchor={ratioAnchor} close={() => ratioMenuOpen.set(false)} above>
                    <View class="rounded-xl border border-border bg-card shadow-lg p-1.5 gap-0.5" style={{ width: 196 }}>
                      <Text class="px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                        选择比例并画成图解
                      </Text>
                      <Each of={[...IMAGE_ASPECT_RATIOS]}>
                        {(spec) => {
                          const selected = () => props.imageRatio?.() === spec().id;
                          return (
                            <View
                              role="button"
                              style={{ cursor: "pointer" }}
                              onPress={() => {
                                ratioMenuOpen.set(false);
                                props.onDrawDiagram?.(spec().id);
                              }}
                              class={
                                selected()
                                  ? "flex-row items-center justify-between gap-2 rounded-lg bg-primary/10 px-2 py-1.5 active:opacity-75"
                                  : "flex-row items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-accent active:opacity-75"
                              }
                            >
                              <View class="flex-row items-center gap-2">
                                <View
                                  class="items-center justify-center"
                                  style={{ width: 16, height: 16 }}
                                >
                                  <View
                                    class={
                                      selected()
                                        ? "rounded-[2px] border border-primary"
                                        : "rounded-[2px] border border-muted-foreground/80"
                                    }
                                    style={{ width: spec().boxW, height: spec().boxH }}
                                  />
                                </View>
                                <View class="gap-0">
                                  <Text class="text-[11px] font-medium text-foreground">
                                    {spec().label}
                                  </Text>
                                  <Text class="text-[9.5px] text-muted-foreground">
                                    {spec().hint}
                                  </Text>
                                </View>
                              </View>
                              <If when={selected()}>
                                <Ico icon={Check} size={11} class={SIP_ACCENT.icon} />
                              </If>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </Popup>
                </If>
              </View>
            </If>
          </View>
        </If>

        <If when={Boolean(props.onGenerateVideo)}>
          <View
            onPress={() => {
              if (!props.videoGenerating?.()) props.onGenerateVideo?.();
            }}
            role="button"
            style={{
              cursor: props.videoGenerating?.() ? "default" : "pointer",
              opacity: props.videoGenerating?.() ? 0.65 : 1,
            }}
            class={
              props.suggestVideo?.()
                ? "flex-row items-center gap-1 rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 hover:bg-primary/15 active:opacity-75"
                : "flex-row items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent active:opacity-75"
            }
          >
            <If
              when={Boolean(props.videoGenerating?.())}
              else={<Ico icon={Clapperboard} size={10} class={SIP_ACCENT.icon} />}
            >
              <SipSpinner size={10} color={SIP_ACCENT.mark} />
            </If>
            <Text
              class={
                props.suggestVideo?.()
                  ? "text-[10px] font-medium text-foreground"
                  : "text-[10px] text-muted-foreground"
              }
            >
              {props.videoGenerating?.()
                ? "制片中…"
                : props.suggestVideo?.()
                  ? "生成图解视频"
                  : "做视频"}
            </Text>
          </View>
        </If>

        <If when={Boolean(props.onRegenerate)}>
          <View
            onPress={() => props.onRegenerate?.()}
            role="button"
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent active:opacity-75"
          >
            <Ico icon={RotateCcw} size={10} class="text-muted-foreground" />
            <Text class="text-[10px] text-muted-foreground">重试</Text>
          </View>
        </If>

        <If when={Boolean(props.onSaveNote)}>
          <View
            onPress={() => props.onSaveNote?.()}
            role="button"
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent active:opacity-75"
          >
            <Ico icon={BookMarked} size={10} class="text-muted-foreground" />
            <Text class="text-[10px] text-muted-foreground">存笔记</Text>
          </View>
        </If>

        <View
          testID="ai-answer-read-aloud"
          onPress={handleReadAloud}
          role="button"
          accessibilityLabel={ttsActive() ? "停止朗读" : "朗读回答"}
          activeStyle={sipPressStyle(false, 0.94)}
          style={{ cursor: "pointer", ...sipButtonTransition() }}
          class={
            ttsActive()
              ? "flex-row items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 hover:bg-primary/15"
              : "flex-row items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent"
          }
        >
          <SipTooltip label={ttsActive() ? "停止朗读这条回答" : "用当前朗读音色读出这条回答"} />
          <If
            when={ttsState() === "loading"}
            else={<Ico icon={ttsActive() ? Square : Volume2} size={10} class={ttsActive() ? SIP_ACCENT.icon : "text-muted-foreground"} />}
          >
            <SipSpinner size={10} color={SIP_ACCENT.mark} />
          </If>
          <Text class={ttsActive() ? "text-[10px] font-medium text-foreground" : "text-[10px] text-muted-foreground"}>
            {ttsState() === "loading" ? "准备中…" : ttsActive() ? "停止" : "朗读"}
          </Text>
        </View>

        <View
          onPress={handleCopy}
          role="button"
          activeStyle={sipPressStyle(false, 0.94)}
          style={{ cursor: "pointer", ...sipButtonTransition() }}
          class="flex-row items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent"
        >
          <Ico
            icon={copied() ? Check : Copy}
            size={10}
            class={copied() ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"}
          />
          <Text
            class={
              copied()
                ? "text-[10px] text-emerald-600 dark:text-emerald-400"
                : "text-[10px] text-muted-foreground"
            }
          >
            {copied() ? "已复制" : "复制"}
          </Text>
        </View>
      </View>
    </View>
  );
}

export interface ComposerQuickPrompt {
  id: string;
  title: string;
  prompt: string;
}

/**
 * Unified ChatGPT / Qiaomu-agent style rounded composer card:
 * - Single elevated rounded-2xl container (no stacked multi-layer bars)
 * - Optional inline active mode chip ONLY when Draw mode is active
 * - Borderless clean text input inside the card
 * - Integrated bottom toolbar: `+` popover menu (Draw mode / Quick Prompts / PDF / Clear) + quiet borderless ChatModelPicker on left, circular Send button on right
 */
export function AiUnifiedComposer(props: {
  value: () => string;
  onChange: (val: string) => void;
  onSubmit: () => void;
  placeholder: () => string;
  busy: () => boolean;
  mode: () => AiComposerMode;
  onModeChange: (m: AiComposerMode) => void;
  ratio: () => ImageAspectRatio;
  onRatioChange: (r: ImageAspectRatio) => void;
  imageStyle?: () => ImageStylePresetId;
  onImageStyleChange?: (s: ImageStylePresetId) => void;
  scope?: QuickPromptScope;
  quickPrompts?: () => readonly ComposerQuickPrompt[];
  onPickPrompt?: (prompt: string) => void;
  hasTurns?: () => boolean;
  onClear?: () => void;
  onExportPdf?: () => void;
  exportingPdf?: () => boolean;
  onToggleVideoConfig?: () => void;
  videoConfigOpen?: () => boolean;
}) {
  const plusAnchor = popupAnchor();
  const plusOpen = signal(false);
  const slashDismissedVal = signal<string | null>(null);
  const slashSelectedIdx = signal(0);
  let lastEsc = escapeDismissTick();

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEsc) {
      lastEsc = t;
      plusOpen.set(false);
      if (slashMenuOpen()) {
        slashDismissedVal.set(props.value());
      }
    }
  });

  const slashQuery = computed(() => parseSlashMenuQuery(props.value()));
  const slashItems = computed<SlashMenuItem[]>(() => {
    const q = slashQuery();
    if (q === null) return [];
    return filterSlashMenuItems(q, {
      scope: props.scope ?? "all",
      hasVideoMode: Boolean(props.onToggleVideoConfig),
    });
  });
  const slashMenuOpen = computed(
    () =>
      !props.busy() &&
      slashQuery() !== null &&
      slashDismissedVal() !== props.value() &&
      slashItems().length > 0
  );

  // Reset highlight index when filter query changes
  let prevSlashQuery: string | null = null;
  effect(() => {
    const q = slashQuery();
    if (q !== prevSlashQuery) {
      prevSlashQuery = q;
      slashSelectedIdx.set(0);
    }
  });

  function applySlashItem(item: SlashMenuItem, action: "execute" | "fill") {
    slashDismissedVal.set(null);
    slashSelectedIdx.set(0);
    if (item.kind === "mode") {
      props.onModeChange(item.mode);
      if (item.ratio) props.onRatioChange(item.ratio);
      if (item.mode === "video" && !props.videoConfigOpen?.()) {
        props.onToggleVideoConfig?.();
      }
      props.onChange("");
      return;
    }
    if (action === "fill") {
      props.onChange(item.body);
      return;
    }
    props.onChange("");
    if (props.onPickPrompt) {
      props.onPickPrompt(item.body);
    } else {
      props.onChange(item.body);
      props.onSubmit();
    }
  }

  effect(() => {
    if (!slashMenuOpen()) return;
    return keymap.bind(
      {
        down: () => {
          const len = slashItems().length;
          if (len === 0) return;
          slashSelectedIdx.update((i) => (i + 1) % len);
        },
        up: () => {
          const len = slashItems().length;
          if (len === 0) return;
          slashSelectedIdx.update((i) => (i - 1 + len) % len);
        },
        tab: () => {
          const items = slashItems();
          const picked = items[Math.min(slashSelectedIdx(), items.length - 1)];
          if (picked) applySlashItem(picked, "fill");
        },
        escape: () => {
          slashDismissedVal.set(props.value());
        },
      },
      { when: "always", repeat: true }
    );
  });

  const liveImageIntent = computed(() => detectImageIntent(props.value()));
  const liveRatioHint = computed(() => extractImageRatioFromText(props.value()));
  const showImageBar = computed(
    () =>
      props.mode() === "draw" ||
      (props.mode() === "ask" && liveImageIntent().mode !== "none")
  );
  const effectiveDisplayRatio = computed<ImageAspectRatio>(
    () => liveRatioHint().ratio ?? props.ratio()
  );
  const canSend = computed(() => !props.busy() && props.value().trim().length > 0);

  return (
    <View class="px-3 pb-3 pt-2 bg-sidebar gap-1.5">
      {/* Inline `/` Slash Command Menu anchored cleanly above the composer */}
      <If when={slashMenuOpen()}>
        <View
          testID="ai-slash-command-menu"
          class="rounded-2xl border border-border bg-card shadow-lg overflow-hidden flex-col"
          style={{ maxHeight: 268 }}
        >
          <Scroll style={{ maxHeight: 236 }} contentClass="p-1.5 gap-0.5">
            <Each of={slashItems()}>
              {(item, idx) => {
                const isSelected = () => slashSelectedIdx() === idx();
                const showModeHeader = () =>
                  idx() === 0 && item().kind === "mode";
                const showPromptHeader = () => {
                  if (item().kind !== "prompt") return false;
                  if (idx() === 0) return true;
                  const prev = slashItems()[idx() - 1];
                  return prev?.kind === "mode";
                };
                return (
                  <View class="gap-0.5">
                    <If when={showModeHeader()}>
                      <Text class="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold text-muted-foreground">
                        创作模式
                      </Text>
                    </If>
                    <If when={showPromptHeader()}>
                      <Text class="px-2.5 pt-1.5 pb-0.5 text-[10px] font-semibold text-muted-foreground">
                        快捷指令
                      </Text>
                    </If>
                    <View
                      role="button"
                      style={{ cursor: "pointer" }}
                      onPress={() => applySlashItem(item(), "execute")}
                      class={
                        isSelected()
                          ? "flex-row items-center justify-between gap-2 rounded-xl bg-primary/10 border border-primary/35 px-2.5 py-1.5 active:opacity-80"
                          : "flex-row items-center justify-between gap-2 rounded-xl border border-transparent hover:bg-accent px-2.5 py-1.5 active:opacity-80"
                      }
                    >
                      <View class="flex-row items-center gap-2 min-w-0 flex-1">
                        <View
                          class="w-6 h-6 rounded-lg items-center justify-center shrink-0"
                          style={{
                            backgroundColor: isSelected()
                              ? "rgba(212, 99, 30, 0.16)"
                              : "rgba(128, 128, 128, 0.10)",
                          }}
                        >
                          <Ico
                            icon={
                              item().kind === "mode"
                                ? (item() as Extract<SlashMenuItem, { kind: "mode" }>).mode === "video"
                                  ? Clapperboard
                                  : ImageIcon
                                : Zap
                            }
                            size={12}
                            class={isSelected() ? SIP_ACCENT.icon : "text-muted-foreground"}
                          />
                        </View>
                        <View class="min-w-0 flex-1 gap-0.5">
                          <View class="flex-row items-center gap-1.5 min-w-0">
                            <Text class="text-[12px] font-medium text-foreground line-clamp-1">
                              {item().title}
                            </Text>
                            <If when={Boolean(item().slash)}>
                              <View class="rounded bg-secondary/80 px-1.5 py-0.25 shrink-0">
                                <Text class="text-[10px] font-mono text-muted-foreground">
                                  /{item().slash}
                                </Text>
                              </View>
                            </If>
                          </View>
                          <Text class="text-[10.5px] text-muted-foreground line-clamp-1">
                            {item().description}
                          </Text>
                        </View>
                      </View>

                      <View class="flex-row items-center gap-1 shrink-0">
                        <If when={item().kind === "prompt"}>
                          <View
                            role="button"
                            style={{ cursor: "pointer" }}
                            onPress={() => applySlashItem(item(), "fill")}
                            class="px-1.5 py-0.5 rounded-md hover:bg-secondary active:opacity-75 flex-row items-center gap-0.5"
                          >
                            <SipTooltip label="填入输入框继续编辑 (Tab)" />
                            <Ico icon={PenLine} size={10} class="text-muted-foreground" />
                          </View>
                        </If>
                        <If when={isSelected()}>
                          <View class="rounded bg-primary/15 px-1.5 py-0.5">
                            <Text class="text-[9.5px] font-mono text-foreground">↵</Text>
                          </View>
                        </If>
                      </View>
                    </View>
                  </View>
                );
              }}
            </Each>
          </Scroll>
          <View class="flex-row items-center justify-between px-3 py-1 border-t border-border/60 bg-secondary/25">
            <Text class="text-[10px] text-muted-foreground">
              ↑↓ 选择 · ↵ 执行 · Tab 填入编辑 · Esc 关闭
            </Text>
            <Text class="text-[10px] text-muted-foreground">
              {slashItems().length} 项
            </Text>
          </View>
        </View>
      </If>

      <View class="rounded-2xl border border-border bg-card px-3 pt-2.5 pb-2 gap-1.5 shadow-sm">
        {/* Inline Active Draw Mode OR Live NL Image-Intent Strip (Zero Chrome in Normal Q&A) */}
        <If when={showImageBar()}>
          <View class="gap-1.5 pb-1">
            <View class="flex-row items-center justify-between gap-1.5 flex-wrap">
              <View class="flex-row items-center gap-1.5 rounded-full bg-secondary border border-border px-2.5 py-0.5">
                <Ico icon={ImageIcon} size={11} class={SIP_ACCENT.icon} />
                <Text class="text-[11px] font-medium text-foreground">
                  {props.mode() === "draw"
                    ? "画图模式"
                    : liveRatioHint().matchedLabel
                      ? `自动生图 · ${liveRatioHint().matchedLabel}`
                      : liveImageIntent().mode === "with_answer"
                        ? "回答并配图"
                        : "自动生图"}
                </Text>
                <If when={props.mode() === "draw"}>
                  <View
                    onPress={() => props.onModeChange("ask")}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-full p-0.5 hover:bg-accent"
                  >
                    <Ico icon={X} size={10} class="text-muted-foreground" />
                  </View>
                </If>
              </View>

              <View class="flex-row items-center gap-1 flex-wrap">
                <Each of={[...IMAGE_ASPECT_RATIOS]}>
                  {(spec) => {
                    const active = () => effectiveDisplayRatio() === spec().id;
                    return (
                      <View
                        onPress={() => props.onRatioChange(spec().id)}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class={
                          active()
                            ? "flex-row items-center gap-1 rounded-md bg-primary px-1.5 py-0.5 active:opacity-75"
                            : "flex-row items-center gap-1 rounded-md bg-secondary hover:bg-accent px-1.5 py-0.5 active:opacity-75"
                        }
                      >
                        <SipTooltip label={() => `${spec().label} · ${spec().hint}`} />
                        <View
                          class={
                            active()
                              ? "rounded-[2px] border border-primary-foreground/90"
                              : "rounded-[2px] border border-muted-foreground/75"
                          }
                          style={{
                            width: Math.max(7, Math.round(spec().boxW * 0.72)),
                            height: Math.max(7, Math.round(spec().boxH * 0.72)),
                          }}
                        />
                        <Text
                          class={
                            active()
                              ? "text-[10px] font-medium text-primary-foreground"
                              : "text-[10px] text-muted-foreground"
                          }
                        >
                          {spec().shortLabel}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>

            <If when={Boolean(props.imageStyle && props.onImageStyleChange)}>
              <View class="flex-row items-center gap-1 flex-wrap">
                <Each of={[...IMAGE_STYLE_PRESETS]}>
                  {(st) => {
                    const active = () => props.imageStyle?.() === st().id;
                    return (
                      <View
                        onPress={() => props.onImageStyleChange?.(st().id)}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class={
                          active()
                            ? "rounded-md border border-primary/50 bg-primary/10 px-1.5 py-0.5 active:opacity-75"
                            : "rounded-md border border-border/60 bg-secondary/30 hover:bg-secondary/70 px-1.5 py-0.5 active:opacity-75"
                        }
                      >
                        <SipTooltip label={() => st().desc} />
                        <Text
                          class={
                            active()
                              ? "text-[10px] font-medium text-foreground"
                              : "text-[10px] text-muted-foreground"
                          }
                        >
                          {st().label}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>
          </View>
        </If>

        {/* Inline Active Video Mode Chip */}
        <If when={props.mode() === "video"}>
          <View class="flex-row items-center justify-between gap-2 pb-1">
            <View class="flex-row items-center gap-1.5 rounded-full bg-secondary border border-border px-2.5 py-0.5">
              <Ico icon={Clapperboard} size={11} class={SIP_ACCENT.icon} />
              <Text class="text-[11px] font-medium text-foreground">讲解视频模式</Text>
              <View
                onPress={() => props.onModeChange("ask")}
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-full p-0.5 hover:bg-accent"
              >
                <Ico icon={X} size={10} class="text-muted-foreground" />
              </View>
            </View>
            <If when={Boolean(props.onToggleVideoConfig)}>
              <View
                onPress={() => props.onToggleVideoConfig?.()}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  props.videoConfigOpen?.()
                    ? "rounded-md bg-primary px-2 py-0.5 active:opacity-75"
                    : "rounded-md bg-secondary hover:bg-accent px-2 py-0.5 active:opacity-75"
                }
              >
                <Text
                  class={
                    props.videoConfigOpen?.()
                      ? "text-[10px] font-medium text-primary-foreground"
                      : "text-[10px] text-muted-foreground"
                  }
                >
                  制片配置
                </Text>
              </View>
            </If>
          </View>
        </If>

        {/* Borderless Clean Input Field */}
        <View class="px-0.5 py-0.5">
          <Input
            value={props.value()}
            placeholder={
              props.mode() === "draw"
                ? "描述想生成的图解、概念图或配图…"
                : props.mode() === "video"
                  ? "输入讲解主题，回车生成视频…"
                  : props.placeholder()
            }
            onChange={(e) => {
              slashDismissedVal.set(null);
              props.onChange(e.value);
            }}
            onSubmit={() => {
              if (slashMenuOpen()) {
                const items = slashItems();
                const picked = items[Math.min(slashSelectedIdx(), items.length - 1)];
                if (picked) {
                  applySlashItem(picked, "execute");
                  return;
                }
              }
              if (canSend()) props.onSubmit();
            }}
            class="min-h-[28px] text-[13px] text-foreground"
          />
        </View>

        {/* Integrated Bottom Toolbar Inside the Same Card */}
        <View class="flex-row items-center justify-between gap-2 pt-0.5">
          <View class="flex-row items-center gap-1 flex-1 min-w-0">
            {/* Qiaomu-agent / ChatGPT Style `+` Action Menu */}
            <View class="relative" style={{ flexShrink: 0 }}>
              <View
                ref={plusAnchor.ref}
                testID="ai-composer-tools" accessibilityLabel="工具与模式"
                accessibilityState={{ expanded: plusOpen(), disabled: props.busy() }}
                onPress={() => {
                  if (!props.busy()) plusOpen.update((v) => !v);
                }}
                role="button"
                style={{ cursor: props.busy() ? "default" : "pointer", opacity: props.busy() ? 0.45 : 1 }}
                class={
                  plusOpen()
                    ? "w-7 h-7 rounded-full bg-accent items-center justify-center"
                    : "w-7 h-7 rounded-full hover:bg-accent active:opacity-75 items-center justify-center"
                }
              >
                <Ico icon={Plus} size={15} class="text-muted-foreground" />
              </View>

              <If when={plusOpen()}>
                <Popup anchor={plusAnchor} close={() => plusOpen.set(false)} above>
                  <View
                    class="rounded-2xl border border-border bg-card shadow-xl overflow-hidden flex-col"
                    style={{ width: 248, maxHeight: 340 }}
                  >
                    <Scroll style={{ maxHeight: 332 }} contentClass="p-1.5 gap-0.5">
                      <Text class="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold text-muted-foreground">
                        工具与模式
                      </Text>
                      <View
                        onPress={() => {
                          plusOpen.set(false);
                          props.onModeChange(props.mode() === "draw" ? "ask" : "draw");
                        }}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="flex-row items-center justify-between gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
                      >
                        <View class="flex-row items-center gap-2">
                          <Ico icon={ImageIcon} size={14} class={SIP_ACCENT.icon} />
                          <Text class="text-[12px] font-medium text-foreground">
                            {props.mode() === "draw" ? "切回文字问答" : "生成图解 / 画图模式"}
                          </Text>
                        </View>
                        <If when={props.mode() === "draw"}>
                          <Ico icon={Check} size={12} class={SIP_ACCENT.icon} />
                        </If>
                      </View>
                      <If when={Boolean(props.onToggleVideoConfig)}>
                        <View
                          onPress={() => {
                            plusOpen.set(false);
                            const next = props.mode() === "video" ? "ask" : "video";
                            props.onModeChange(next);
                            if (next === "video" && !props.videoConfigOpen?.()) {
                              props.onToggleVideoConfig?.();
                            }
                          }}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="flex-row items-center justify-between gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
                        >
                          <View class="flex-row items-center gap-2">
                            <Ico icon={Clapperboard} size={14} class={SIP_ACCENT.icon} />
                            <Text class="text-[12px] font-medium text-foreground">
                              {props.mode() === "video" ? "切回文字问答" : "生成讲解视频 (MP4)"}
                            </Text>
                          </View>
                          <If when={props.mode() === "video"}>
                            <Ico icon={Check} size={12} class={SIP_ACCENT.icon} />
                          </If>
                        </View>
                      </If>

                      <If when={(props.quickPrompts?.()?.length ?? 0) > 0 && Boolean(props.onPickPrompt)}>
                        <View class="my-1 border-t border-border" />
                        <Text class="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold text-muted-foreground">
                          快捷提问
                        </Text>
                        <Each of={[...(props.quickPrompts?.() ?? [])]}>
                          {(qp) => (
                            <View
                              onPress={() => {
                                plusOpen.set(false);
                                props.onPickPrompt?.(qp().prompt);
                              }}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                            >
                              <Ico icon={MessageSquare} size={12} class="text-muted-foreground" />
                              <Text class="flex-1 min-w-0 line-clamp-1 text-[12px] text-foreground">
                                {qp().title}
                              </Text>
                            </View>
                          )}
                        </Each>
                      </If>

                      <If when={Boolean(props.hasTurns?.()) && (Boolean(props.onExportPdf) || Boolean(props.onClear))}>
                        <View class="my-1 border-t border-border" />
                        <If when={Boolean(props.onExportPdf)}>
                          <View
                            onPress={() => {
                              plusOpen.set(false);
                              props.onExportPdf?.();
                            }}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                          >
                            <Ico icon={Download} size={13} class="text-muted-foreground" />
                            <Text class="text-[12px] text-foreground">
                              {props.exportingPdf?.() ? "正在导出 PDF…" : "导出对话为 PDF"}
                            </Text>
                          </View>
                        </If>
                        <If when={Boolean(props.onClear)}>
                          <View
                            onPress={() => {
                              plusOpen.set(false);
                              props.onClear?.();
                            }}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                          >
                            <Ico icon={Trash2} size={13} class="text-muted-foreground" />
                            <Text class="text-[12px] text-muted-foreground">清空当前对话</Text>
                          </View>
                        </If>
                      </If>
                    </Scroll>
                  </View>
                </Popup>
              </If>
            </View>

            {/* Lightning Quick Prompts Trigger */}
            <QuickPromptsPopover
              disabled={props.busy}
              onRunPrompt={(body) => {
                if (props.onPickPrompt) {
                  props.onPickPrompt(body);
                } else {
                  props.onChange(body);
                  props.onSubmit();
                }
              }}
              onFillPrompt={(body) => props.onChange(body)}
            />

            {/* Magpie-Style Model & Reasoning Effort Switcher */}
            <ChatModelPicker />
          </View>

          {/* Circular Send / Loading Button */}
          <View
            testID="ai-composer-send"
            onPress={() => {
              if (canSend()) props.onSubmit();
            }}
            role="button"
            style={{
              cursor: canSend() ? "pointer" : "default",
              flexShrink: 0,
              opacity: props.busy() ? 0.85 : canSend() ? 1 : 0.4,
            }}
            class={
              canSend() || props.busy()
                ? "w-7 h-7 rounded-full bg-primary items-center justify-center active:opacity-75"
                : "w-7 h-7 rounded-full bg-muted items-center justify-center"
            }
          >
            <If
              when={props.busy()}
              else={
                <Ico
                  icon={Send}
                  size={13}
                  class={canSend() ? "text-primary-foreground" : "text-muted-foreground"}
                />
              }
            >
              <SipSpinner size={12} color="#FFFFFF" trackColor="rgba(255,255,255,0.28)" />
            </If>
          </View>
        </View>
      </View>
    </View>
  );
}

/** Designme.dev-style Composer Mode Toggle (kept for backward compatibility if needed). */
export function AiComposerModeBar(props: {
  mode: () => AiComposerMode;
  onModeChange: (m: AiComposerMode) => void;
  ratio: () => ImageAspectRatio;
  onRatioChange: (r: ImageAspectRatio) => void;
}) {
  const ratios: ImageAspectRatio[] = ["1:1", "3:4", "4:3", "16:9", "9:16"];
  return (
    <View class="flex-row items-center justify-between gap-2">
      <View class="flex-row items-center gap-1 rounded-lg border border-border bg-card p-0.5">
        <View
          onPress={() => props.onModeChange("ask")}
          role="button"
          style={{ cursor: "pointer" }}
          class={
            props.mode() === "ask"
              ? "flex-row items-center gap-1 rounded-md bg-primary px-2 py-0.5 active:opacity-75"
              : "flex-row items-center gap-1 rounded-md px-2 py-0.5 hover:bg-accent active:opacity-75"
          }
        >
          <Ico
            icon={MessageSquare}
            size={10}
            class={props.mode() === "ask" ? "text-primary-foreground" : "text-muted-foreground"}
          />
          <Text
            class={
              props.mode() === "ask"
                ? "text-[10.5px] font-medium text-primary-foreground"
                : "text-[10.5px] text-muted-foreground"
            }
          >
            问答
          </Text>
        </View>
        <View
          onPress={() => props.onModeChange("draw")}
          role="button"
          style={{ cursor: "pointer" }}
          class={
            props.mode() === "draw"
              ? "flex-row items-center gap-1 rounded-md bg-primary px-2 py-0.5 active:opacity-75"
              : "flex-row items-center gap-1 rounded-md px-2 py-0.5 hover:bg-accent active:opacity-75"
          }
        >
          <Ico
            icon={ImageIcon}
            size={10}
            class={props.mode() === "draw" ? "text-primary-foreground" : "text-muted-foreground"}
          />
          <Text
            class={
              props.mode() === "draw"
                ? "text-[10.5px] font-medium text-primary-foreground"
                : "text-[10.5px] text-muted-foreground"
            }
          >
            画图
          </Text>
        </View>
      </View>

      <If when={props.mode() === "draw"}>
        <View class="flex-row items-center gap-1">
          <Each of={ratios}>
            {(r) => (
              <View
                onPress={() => props.onRatioChange(r())}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  props.ratio() === r()
                    ? "rounded border border-transparent bg-primary px-1.5 py-0.5 active:opacity-75"
                    : "rounded border border-border bg-card hover:bg-accent px-1.5 py-0.5 active:opacity-75"
                }
              >
                <Text
                  class={
                    props.ratio() === r()
                      ? "text-[10px] font-medium text-primary-foreground"
                      : "text-[10px] text-muted-foreground"
                  }
                >
                  {r()}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

/** Designme.dev-style Follow-up suggestion chips after the latest answer. */
export function AiFollowUpChips(props: {
  suggestions: () => string[];
  disabled?: () => boolean;
  onPick: (prompt: string) => void;
}) {
  return (
    <If when={props.suggestions().length > 0}>
      <View class="flex-row flex-wrap gap-1.5 pt-1">
        <Each of={props.suggestions()}>
          {(item) => (
            <View
              onPress={() => {
                if (!props.disabled?.()) props.onPick(item());
              }}
              role="button"
              style={{ cursor: props.disabled?.() ? "default" : "pointer", opacity: props.disabled?.() ? 0.55 : 1 }}
              class="rounded-full border border-border bg-sidebar hover:bg-accent px-2.5 py-1 active:opacity-75"
            >
              <Text class="text-[11px] text-muted-foreground">{item()}</Text>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
}
