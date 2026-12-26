/**
 * [INPUT]: AnswerSpeechButton 朗读回答，离开视图后由迷你朗读条接管。voiceInput 向输入框插入听写草稿。AnswerSpeechButton 朗读回答。NSH 提供布局、滚动和剪贴板。
 * [OUTPUT]: 移除 Q1/Q2/Q3 AiQuestionNavRail，升级 createChatAutoScroll 为方案 A「提问顶置 + 屏外静默生成 + 悬浮回底胶囊 AiScrollToBottomPill + 按需礼貌跟底」，AiSelectableMessageRow 支持 rowRef/onLayout，新增微信式多选消息行与底部操作栏，升级 AiAnswerActionBar 为「存笔记 | ▾」分体按钮并可用当前音色朗读（离开视图后继续后台播放），AiUnifiedComposer 支持 /笔记 斜杠指令与多选入口。助理按实际绘图来源显示可取消的提示。问答共用选择（含防失焦误销毁的 `createAiAnswerSelectionState` 延迟收起与交互锁定状态机）、操作栏、消息导航和输入框。听写时回车只结束录音。空框接收 Tab 预测。滚动控制器按正文末端判断未读。回底时跟随流式回答，手动上翻时暂停。
 * [POS]: Shared Designme.dev-inspired conversational AI primitives reused across ArticleReader, MediaCompanionPanel, and BookReaderInspector
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { allocateThinkingSeed } from "../utils/assistantThinking";
import { sipButtonTransition, sipPressStyle } from "../utils/motion";
import { SIP_ACCENT } from "../utils/tokens";
import {
  Canvas,
  cleanup,
  Clipboard,
  computed,
  effect,
  keymap,
  Overlay,
  reduceMotion,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  type Bounds,
  type InputRef,
  type Point,
  type ScrollEvent,
  type ScrollRef,
  type ViewRef,
  type WheelEvent,
} from "nsh";
import { Input } from "nsh/base";
import { escapeDismissTick, notify, warmDesktopAi } from "../store/appStore";
import {
  BookMarked,
  Check,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Copy,
  Download,
  Ellipsis,
  Feather,
  FileText,
  History,
  ImageIcon,
  Layers,
  MessageSquare,
  Palette,
  PenLine,
  Play,
  Plus,
  Quote,
  RotateCcw,
  Search,
  Send,
  Square,
  Trash2,
  Volume2,
  X,
  Zap,
  Ico,
} from "./Icons";
import { createVoiceInput } from "./voiceInput";
import { CancelVoice, VoiceButton, VoiceStatus } from "./VoiceControls";
import { ChatModelPicker } from "./ChatModelPicker";
import { openPopupCount, Popup, popupAnchor, SipPopoverCard } from "./Popup";
import { QuickPromptsPopover } from "./QuickPromptsPopover";
import { SipSpinner, SipWorkingDot } from "./SipArt";
import { SipTooltip } from "./SipTooltip";
import { t } from "../utils/i18n";
import {
  computeActiveTurnIndex,
  createProgrammaticScrollGuard,
  extractWheelDelta,
  isUnchangedExtentUpwardScroll,
  resolveReadingRestoreTarget,
  shouldRearmFollowOnScroll,
  shouldRepinAtBottom,
  shouldRepinOnWheel,
  shouldShowJumpToBottomPill,
  shouldUnpinOnWheel,
  TOP_ANCHOR_PADDING_PX,
} from "../utils/scrollFollowIntent";
import {
  clampQuotePreview,
  createPastedTextBlock,
  createPromptHistoryNav,
  formatCleanCopyText,
  shouldFoldPastedText,
  stripHiddenPromptCharacters,
  type ChatContextUsage,
  type PastedTextBlock,
  type QueuedChatPrompt,
} from "../utils/chatInteractions";
import { markComposerTyping } from "../utils/streamingReveal";
import { AnswerSpeechButton } from "./AnswerSpeechButton";
import { summarizeBuiltInPrompt } from "./AiUserMessageBubble";
import type { AiNoteSaveMode } from "../utils/aiChatNotes";
import {
  extractImageRatioFromText,
  getImageStylePreset,
  IMAGE_ASPECT_RATIOS,
  INFOGRAPHIC_STYLE_PRESETS,
  type ImageAspectRatio,
  type InfographicStyleId,
  type ImageStylePresetId,
} from "../utils/imageArtifacts";
import {
  filterSlashMenuItems,
  parseSlashMenuQuery,
  type QuickPromptScope,
  type SlashMenuItem,
} from "../utils/quickPrompts";

export type AiComposerMode = "ask" | "draw" | "video";
export type { ImageAspectRatio, InfographicStyleId, ImageStylePresetId };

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

const VECTOR_DIAGRAM_RE =
  /(?:思维导图|脑图|心智图|流程图|架构图|时序图|序列图|状态图|类图|er\s*图|甘特图|桑基图|象限图|四象限|看板图|鱼骨图|韦恩图|雷达图|树状图|关系图|拓扑图|结构图|饼图|折线图|柱状图|mermaid|mindmap|flowchart|sequence\s+diagram|gantt|diagram)/i;

/**
 * Detect natural-language image generation intent in any Q&A input:
 * - `direct`: user explicitly wants an image right away (e.g. "生成一个小狗", "调用图片模型生成一个小狗", "画一张信息图")
 * - `with_answer`: user asks for text explanation + accompanying visual (e.g. "解释这个原理并配一张图")
 * - `none`: ordinary text Q&A or vector diagram (mindmap/flowchart/etc. handled by obsidianmd/pele)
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

  // 3b. Vector diagrams & mindmaps belong to obsidianmd/pele, NOT raster image generation
  if (VECTOR_DIAGRAM_RE.test(text)) {
    return { mode: "none" };
  }

  // 4. Combined text explanation + accompanying image request
  const asksWithVisual =
    /(?:并|并且|顺便|同时|然后|再|附带|顺手)\s*(?:帮我|给我)?\s*(?:配|画|生成|附|做)(?:一张|一幅|个|张)?(?:图|配图|图解|示意图|信息图|插图|插画)/i.test(
      text
    ) || /(?:图文并茂|配图说明|画图解释|配一张图|画一张图解)/i.test(text);
  if (
    asksWithVisual &&
    /(?:解释|介绍|讲讲|分析|总结|梳理|说明|聊聊|什么是|原理|概念|核心)/i.test(text)
  ) {
    return { mode: "with_answer", promptHint: text };
  }

  // 5. Direct Chinese / English imperative image requests (require a real object >= 2 chars after classifier)
  const drawMatch = text.match(
    /^(?:请|帮我|给我|麻烦|直接|试着)?\s*(?:画|绘制|生图|画图|作画|出图|配图)(?:一张|一幅|一个|一只|一条|一朵|一座|几张|张|幅|个|只)?\s*([\s\S]*)$/i
  );
  if (drawMatch) {
    const residual = (drawMatch[1] ?? "")
      .replace(/^(?:一张|一幅|一个|一只|一条|一朵|一座|几张|张|幅|个|只)\s*/, "")
      .trim();
    if (residual.length >= 2) {
      return { mode: "direct", prompt: text };
    }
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

/** Build a style-neutral infographic prompt from an assistant's text answer (style is injected cleanly by useChatImageGen + Rust director). */
export function buildDiagramPromptFromAnswer(answer: string, title?: string): string {
  const clean = answer
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 750);
  const head = title?.trim() ? `主题：《${title.trim().slice(0, 48)}》。` : "";
  return `请将以下核心观点提炼为一张出版级中文信息图（Infographic），突出结论型主标题、关键数据锚点与 3~4 个结构化核心模块，严格控字并保持充分留白：${head}核心内容：${clean}`;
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
  label: (elapsedSec: number, seed: number) => string;
  steps?: () => string[];
  testID?: string;
  seed?: number;
}) {
  const startedAt = Date.now();
  const sessionSeed = props.seed ?? allocateThinkingSeed();
  const elapsedSec = signal(0);
  const expanded = signal(false);

  const timer = setInterval(() => {
    elapsedSec.set(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
  }, 500);
  cleanup(() => clearInterval(timer));

  const stepList = computed(() => props.steps?.() ?? []);

  return (
    <View
      testID={props.testID}
      class="self-start rounded-2xl border border-border bg-card px-3.5 py-2.5 gap-1.5 max-w-[92%]"
    >
      <View
        testID={props.testID ? `${props.testID}-toggle` : undefined}
        onPress={() => {
          if (stepList().length > 0) expanded.update((v) => !v);
        }}
        role={stepList().length > 0 ? "button" : undefined}
        style={{ cursor: stepList().length > 0 ? "pointer" : "default" }}
        class={
          stepList().length > 0
            ? "flex-row items-center gap-2 active:opacity-75"
            : "flex-row items-center gap-2"
        }
      >
        <SipSpinner size={13} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.2)" />
        <Text
          testID={props.testID ? `${props.testID}-label` : undefined}
          class="text-[12px] font-medium text-foreground"
        >
          {props.label(elapsedSec(), sessionSeed)}
        </Text>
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

export interface ChatAutoScrollController {
  scrollRef: (r: ScrollRef | null) => void;
  anchorRef: (r: ViewRef | null) => void;
  bottomRef: (r: ViewRef | null) => void;
  onViewportLayout: (e: { bounds: Bounds }) => void;
  onAnchorLayout: (e: { bounds: Bounds }) => void;
  onTurnLayout: (turnIndex: number, e: { bounds: Bounds }) => void;
  onBottomLayout: (e: { bounds: Bounds }) => void;
  onScroll: (e: ScrollEvent) => void;
  onScrollDragStart: () => void;
  onWheel: (e: WheelEvent) => void;
  spacerHeight: () => number;
  showJumpPill: () => boolean;
  activeTurnIndex: () => number | null;
  unreadStartIndex: () => number | null;
  unreadCount: (totalTurns: number) => number;
  syncTurnCount: (count: number) => void;
  clearUnread: () => void;
  prevQuestionAbove: (
    turns: ReadonlyArray<{ role: string; content: string }>
  ) => { turnIndex: number; preview: string } | null;
  dismissPrevQuestionForTurn: (turnIndex: number) => void;
  syncScope: (scopeKey: string) => void;
  scrollToTurn: (turnIndex: number, animated?: boolean) => void;
  scrollToTop: (animated?: boolean) => void;
  scrollBy: (deltaY: number, animated?: boolean) => void;
  resetToBottom: () => void;
  anchorNewTurn: () => void;
  jumpToBottom: (animated?: boolean) => void;
  /** Backwards-compatible alias for resetToBottom */
  scrollToBottom: (animated?: boolean, settle?: boolean) => void;
  /** Backwards-compatible no-op/guarded helper (no longer force-scrolls during streaming) */
  followIfPinned: (animated?: boolean) => void;
  pauseForJump: () => void;
  dispose: () => void;
}

const UNREAD_END_TOLERANCE_PX = 28;

/**
 * Top-anchored AI chat scroll controller (Scheme A + Orca reading-position memory):
 * - Reactive signals are NEVER read inside imperative methods (resetToBottom, syncScope,
 *   anchorNewTurn, jumpToBottom) so calling them inside an effect() cannot accidentally
 *   subscribe that effect to showJumpPill/spacerHeight and yank the user back to bottom.
 * - Opening/switching a scope restores saved reading offset if the reader had scrolled up;
 *   otherwise snaps to bottom.
 * - Submitting a new user question pins it cleanly to the top of the viewport (when it fits
 *   with MIN_VISIBLE_REPLY_OPENING_PX left for the reply) with a shrinking bottom spacer.
 * - Any upward wheel, drag, scrollbar move, or scroll key immediately detaches auto-follow.
 */
export function createChatAutoScroll(options?: {
  isStreaming?: () => boolean;
  maxScopes?: number;
}): ChatAutoScrollController {
  const spacerHeightSig = signal(0);
  const showJumpPillSig = signal(false);
  const activeTurnIndexSig = signal<number | null>(null);
  const unreadStartIndexSig = signal<number | null>(null);
  const prevQuestionVisibleSig = signal(false);

  // Plain JS mirrors: prevent accidental reactive tracking when mutated inside effects.
  let spacerHeightVal = 0;
  let showJumpPillVal = false;
  let activeTurnIndexVal: number | null = null;
  let unreadStartVal: number | null = null;
  let pendingUnread: { start: number; visibleEnd: number } | null = null;
  let prevTurnCount = 0;
  let prevQuestionVisibleVal = false;
  let suppressedUserTurnIdx: number | null = null;
  let prevQTimer: ReturnType<typeof setTimeout> | null = null;

  let scrollEl: ScrollRef | null = null;
  let anchorEl: ViewRef | null = null;
  let bottomEl: ViewRef | null = null;
  let viewportH = 0;
  let scrollY = 0;
  let lastScrollContentH = 0;
  let bottomInset = 0;
  let animatingToY: number | null = null;
  let animGuardUntil = 0;
  let followLayoutUntil = 0;
  let anchorY = -1;
  let contentEndY = 0;
  let anchorActive = false;
  let pendingAnchorScroll = false;
  let userTouchedSinceAnchor = false;
  let followBottom = false;
  let currentScopeKey = "";
  let settleTimer1: ReturnType<typeof setTimeout> | null = null;
  let settleTimer2: ReturnType<typeof setTimeout> | null = null;

  const maxScopes = options?.maxScopes ?? 60;
  const scopeMemory = new Map<string, { y: number; atBottom: boolean }>();
  const turnBounds = new Map<number, { y: number; end: number }>();
  // Short grace for instant programmatic scroll events; longer animGuardUntil for animated glides.
  const programmaticGuard = createProgrammaticScrollGuard(120);

  function isProgrammaticNow(): boolean {
    return programmaticGuard.isProgrammatic() || Date.now() <= animGuardUntil;
  }

  function setSpacerHeight(next: number) {
    const val = Math.max(0, Math.round(next));
    if (val === spacerHeightVal) return;
    spacerHeightVal = val;
    untracked(() => spacerHeightSig.set(val));
  }

  function setShowJumpPill(next: boolean) {
    if (next === showJumpPillVal) return;
    showJumpPillVal = next;
    untracked(() => showJumpPillSig.set(next));
  }

  function setActiveTurnIndex(next: number | null) {
    if (next === activeTurnIndexVal) return;
    activeTurnIndexVal = next;
    untracked(() => activeTurnIndexSig.set(next));
  }

  function setUnreadStart(next: number | null) {
    if (next === unreadStartVal) return;
    unreadStartVal = next;
    untracked(() => unreadStartIndexSig.set(next));
  }

  function setPrevQuestionVisible(next: boolean) {
    if (next === prevQuestionVisibleVal) return;
    prevQuestionVisibleVal = next;
    untracked(() => prevQuestionVisibleSig.set(next));
  }

  function clearPrevQTimer() {
    if (prevQTimer) {
      clearTimeout(prevQTimer);
      prevQTimer = null;
    }
  }

  function bumpPrevQuestionChip() {
    suppressedUserTurnIdx = null;
    setPrevQuestionVisible(true);
    clearPrevQTimer();
    prevQTimer = setTimeout(() => {
      prevQTimer = null;
      setPrevQuestionVisible(false);
    }, 3000);
  }

  function clearUnread() {
    pendingUnread = null;
    setUnreadStart(null);
  }

  function replyEndIsVisible(end = contentEndY || effectiveRealEndY()) {
    return viewportH > 0 && end > 0 && end <= scrollY + viewportH + UNREAD_END_TOLERANCE_PX;
  }

  function syncTurnCount(count: number) {
    const safe = Math.max(0, Math.floor(count));
    if (safe < prevTurnCount) {
      // History cleared or rewound
      clearUnread();
      for (const index of turnBounds.keys()) {
        if (index >= safe) turnBounds.delete(index);
      }
      prevTurnCount = safe;
      return;
    }
    if (followBottom && safe > prevTurnCount) {
      followLayoutUntil = Date.now() + 400;
    }
    if (!followBottom && prevTurnCount > 0 && safe > prevTurnCount && unreadStartVal === null) {
      const measuredTurn = turnBounds.get(safe - 1);
      const end = Math.max(contentEndY || effectiveRealEndY(), measuredTurn?.end ?? 0);
      if (replyEndIsVisible(end)) {
        // 流式正文可以先布局，落盘也可以先于新正文布局。等正文确实伸出视口再记未读。
        if (measuredTurn) pendingUnread = null;
        else pendingUnread ??= { start: prevTurnCount, visibleEnd: scrollY + viewportH };
      } else {
        setUnreadStart(pendingUnread?.start ?? prevTurnCount);
        pendingUnread = null;
      }
    }
    prevTurnCount = safe;
  }

  function dismissPrevQuestionForTurn(turnIndex: number) {
    suppressedUserTurnIdx = turnIndex;
    clearPrevQTimer();
    setPrevQuestionVisible(false);
  }

  function prevQuestionAbove(
    turns: ReadonlyArray<{ role: string; content: string }>
  ): { turnIndex: number; preview: string } | null {
    if (!prevQuestionVisibleSig()) return null;
    const active = activeTurnIndexSig();
    if (active === null) return null;
    for (let i = Math.min(active, turns.length - 1); i >= 0; i--) {
      const turn = turns[i];
      if (!turn || turn.role !== "user") continue;
      if (suppressedUserTurnIdx === i) return null;
      const y = turnBounds.get(i)?.y;
      if (y === undefined) continue;
      if (y < scrollY - 28) {
        const raw = turn.content || "";
        const preset = summarizeBuiltInPrompt(raw);
        const clean = (preset ? preset.label : raw).replace(/\s+/g, " ").trim();
        return {
          turnIndex: i,
          preview: clean.length > 28 ? `${clean.slice(0, 28)}…` : clean,
        };
      }
      return null;
    }
    return null;
  }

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

  function isStreamingNow(): boolean {
    return Boolean(untracked(() => options?.isStreaming?.()));
  }

  function effectiveRealEndY(scrollContentHeight?: number): number {
    const h = scrollContentHeight ?? lastScrollContentH;
    const paddedEnd = contentEndY > 0 ? contentEndY + bottomInset : 0;
    return Math.max(paddedEnd, Math.max(0, h));
  }

  function saveCurrentScopePosition() {
    if (!currentScopeKey || viewportH <= 0) return;
    const realEnd = effectiveRealEndY();
    const dist = realEnd > 0 ? Math.max(0, realEnd - (scrollY + viewportH)) : 0;
    const atBottom = dist <= 24;
    if (scopeMemory.has(currentScopeKey)) scopeMemory.delete(currentScopeKey);
    scopeMemory.set(currentScopeKey, { y: Math.max(0, Math.round(scrollY)), atBottom });
    while (scopeMemory.size > maxScopes) {
      const oldest = scopeMemory.keys().next().value;
      if (oldest === undefined) break;
      scopeMemory.delete(oldest);
    }
  }

  function updateActiveTurn() {
    if (turnBounds.size === 0) {
      setActiveTurnIndex(null);
      return;
    }
    const sorted = Array.from(turnBounds.entries())
      .map(([turnIndex, { y }]) => ({ turnIndex, y }))
      .sort((a, b) => a.turnIndex - b.turnIndex);
    setActiveTurnIndex(computeActiveTurnIndex(sorted, scrollY, TOP_ANCHOR_PADDING_PX));
  }

  function updateJumpPill(scrollContentHeight?: number) {
    if (followBottom && (isStreamingNow() || animatingToY !== null)) {
      setShowJumpPill(false);
      return;
    }
    const realEnd = effectiveRealEndY(scrollContentHeight);
    const dist = viewportH > 0 ? Math.max(0, realEnd - (scrollY + viewportH)) : 0;
    const next = shouldShowJumpToBottomPill({
      distanceFromRealBottom: dist,
      isStreaming: isStreamingNow(),
      currentlyVisible: showJumpPillVal,
    });
    setShowJumpPill(next);
  }

  function recomputeSpacer() {
    // Orca / T3 Code natural follow-bottom: zero fake trailing spacer so nothing ever collapses/jumps.
    setSpacerHeight(0);
  }

  function scrollToY(y: number, animated: boolean) {
    const target = Math.max(0, y);
    if (animated) {
      animatingToY = target;
      animGuardUntil = Date.now() + 480;
    } else {
      animatingToY = null;
      animGuardUntil = 0;
      programmaticGuard.markProgrammatic();
    }
    if (scrollEl) {
      scrollEl.scrollTo({ y: target, animated });
    }
    if (!animated) {
      scrollY = target;
    }
    updateActiveTurn();
  }

  function revealEnd(animated: boolean) {
    const targetEnd = effectiveRealEndY();
    if (scrollEl && viewportH > 0 && targetEnd > 0) {
      scrollToY(Math.max(0, targetEnd - viewportH), animated);
      return;
    }
    if (!bottomEl) return;
    if (animated) {
      animGuardUntil = Date.now() + 480;
    } else {
      programmaticGuard.markProgrammatic();
    }
    bottomEl.reveal({ vertical: "end", animated });
  }

  function detachForUserIntent() {
    clearTimers();
    programmaticGuard.clear();
    animatingToY = null;
    animGuardUntil = 0;
    followLayoutUntil = 0;
    pendingAnchorScroll = false;
    anchorActive = false;
    userTouchedSinceAnchor = true;
    followBottom = false;
    setSpacerHeight(0);
  }

  function resetToBottom() {
    clearTimers();
    anchorActive = false;
    followBottom = true;
    followLayoutUntil = Date.now() + 400;
    pendingAnchorScroll = false;
    userTouchedSinceAnchor = false;
    anchorEl = null;
    anchorY = -1;
    setSpacerHeight(0);
    setShowJumpPill(false);
    clearUnread();
    revealEnd(false);
    settleTimer1 = setTimeout(() => {
      settleTimer1 = null;
      if (followBottom && !userTouchedSinceAnchor) revealEnd(false);
    }, 90);
    settleTimer2 = setTimeout(() => {
      settleTimer2 = null;
      if (followBottom && !userTouchedSinceAnchor) revealEnd(false);
    }, 220);
  }

  function syncScope(scopeKey: string) {
    if (!scopeKey) return;
    if (scopeKey === currentScopeKey) return;
    if (currentScopeKey) {
      saveCurrentScopePosition();
    }
    currentScopeKey = scopeKey;
    contentEndY = 0;
    lastScrollContentH = 0;
    bottomInset = 0;
    animatingToY = null;
    animGuardUntil = 0;
    followLayoutUntil = 0;
    turnBounds.clear();
    prevTurnCount = 0;
    suppressedUserTurnIdx = null;
    clearPrevQTimer();
    setPrevQuestionVisible(false);
    clearUnread();
    setActiveTurnIndex(null);
    clearTimers();
    anchorActive = false;
    followBottom = false;
    pendingAnchorScroll = false;
    userTouchedSinceAnchor = false;
    anchorEl = null;
    anchorY = -1;
    setSpacerHeight(0);

    const saved = scopeMemory.get(scopeKey);
    if (saved && !saved.atBottom && saved.y >= 0) {
      const target = resolveReadingRestoreTarget({
        saved,
        contentHeight: contentEndY,
        viewportHeight: viewportH,
      });
      if (target.mode === "offset") {
        scrollToY(target.y, false);
        updateJumpPill();
        settleTimer1 = setTimeout(() => {
          settleTimer1 = null;
          if (!anchorActive && !userTouchedSinceAnchor && currentScopeKey === scopeKey) {
            const settled = resolveReadingRestoreTarget({
              saved,
              contentHeight: contentEndY,
              viewportHeight: viewportH,
            });
            scrollToY(settled.y, false);
            updateJumpPill();
          }
        }, 90);
        return;
      }
    }
    resetToBottom();
  }

  function anchorNewTurn() {
    clearTimers();
    anchorActive = false;
    pendingAnchorScroll = false;
    userTouchedSinceAnchor = false;
    followBottom = true;
    followLayoutUntil = Date.now() + 400;
    anchorEl = null;
    anchorY = -1;
    setSpacerHeight(0);
    setShowJumpPill(false);
    clearUnread();
    revealEnd(!reduceMotion());
    settleTimer1 = setTimeout(() => {
      settleTimer1 = null;
      if (followBottom && !userTouchedSinceAnchor) {
        revealEnd(false);
      }
    }, 80);
  }

  function jumpToBottom(animated = true) {
    clearTimers();
    pendingAnchorScroll = false;
    anchorActive = false;
    userTouchedSinceAnchor = false;
    followBottom = true;
    followLayoutUntil = Date.now() + 400;
    setSpacerHeight(0);
    setShowJumpPill(false);
    clearUnread();
    revealEnd(animated);
    saveCurrentScopePosition();
  }

  function scrollToTurn(turnIndex: number, animated = true) {
    detachForUserIntent();
    const y = turnBounds.get(turnIndex)?.y;
    if (y !== undefined && scrollEl) {
      scrollToY(Math.max(0, y - TOP_ANCHOR_PADDING_PX), animated);
      updateJumpPill();
      saveCurrentScopePosition();
    }
  }

  function scrollToTop(animated = true) {
    detachForUserIntent();
    scrollToY(0, animated);
    updateJumpPill();
    saveCurrentScopePosition();
  }

  function scrollBy(deltaY: number, animated = false) {
    detachForUserIntent();
    const realEnd = effectiveRealEndY();
    const maxY = viewportH > 0 ? Math.max(0, realEnd + spacerHeightVal - viewportH) : Math.max(0, scrollY + deltaY);
    const nextY = Math.max(0, Math.min(maxY, scrollY + deltaY));
    scrollToY(nextY, animated);
    updateJumpPill();
    saveCurrentScopePosition();
  }

  return {
    scrollRef(r) {
      if (!r) {
        saveCurrentScopePosition();
        clearTimers();
        scrollEl = null;
        return;
      }
      scrollEl = r;
      if (currentScopeKey && !anchorActive && !pendingAnchorScroll) {
        const saved = scopeMemory.get(currentScopeKey);
        if (saved && !saved.atBottom && saved.y > 0) {
          const restoreScope = currentScopeKey;
          scrollToY(saved.y, false);
          updateJumpPill();
          clearTimers();
          settleTimer1 = setTimeout(() => {
            settleTimer1 = null;
            if (!anchorActive && !userTouchedSinceAnchor && currentScopeKey === restoreScope) {
              const settled = resolveReadingRestoreTarget({
                saved,
                contentHeight: contentEndY,
                viewportHeight: viewportH,
              });
              scrollToY(settled.y, false);
              updateJumpPill();
            }
          }, 90);
        } else {
          revealEnd(false);
        }
      }
    },
    anchorRef(r) {
      anchorEl = r;
    },
    bottomRef(r) {
      bottomEl = r;
      if (r && !anchorActive && !pendingAnchorScroll && currentScopeKey) {
        const saved = scopeMemory.get(currentScopeKey);
        if (!saved || saved.atBottom) {
          revealEnd(false);
        }
      } else if (r && !anchorActive && !pendingAnchorScroll && !currentScopeKey) {
        revealEnd(false);
      }
    },
    onViewportLayout(e) {
      if (e.bounds.size.height > 0) {
        viewportH = e.bounds.size.height;
      }
      recomputeSpacer();
      updateJumpPill();
      updateActiveTurn();
      if (replyEndIsVisible()) setUnreadStart(null);
    },
    onAnchorLayout(e) {
      anchorY = e.bounds.origin.y;
      if (
        followBottom &&
        !userTouchedSinceAnchor &&
        viewportH > 0 &&
        (isStreamingNow() || Date.now() <= followLayoutUntil)
      ) {
        const target = Math.max(0, effectiveRealEndY() - viewportH);
        if (target > scrollY + 1) {
          scrollToY(target, false);
        }
      }
    },
    onTurnLayout(turnIndex, e) {
      const y = e.bounds.origin.y;
      const end = y + e.bounds.size.height;
      turnBounds.set(turnIndex, { y, end });
      if (pendingUnread && turnIndex === prevTurnCount - 1 && replyEndIsVisible(end)) pendingUnread = null;
      updateActiveTurn();
    },
    onBottomLayout(e) {
      const prevEnd = contentEndY;
      contentEndY = e.bounds.origin.y;
      recomputeSpacer();
      if (
        followBottom &&
        !userTouchedSinceAnchor &&
        viewportH > 0 &&
        (isStreamingNow() || Date.now() <= followLayoutUntil)
      ) {
        const target = Math.max(0, effectiveRealEndY() - viewportH);
        if (contentEndY > prevEnd + 1 || target > scrollY + 1) {
          scrollToY(target, false);
        }
      }
      updateJumpPill();
      if (pendingUnread && contentEndY !== prevEnd) {
        const { start, visibleEnd } = pendingUnread;
        pendingUnread = null;
        if (!followBottom && contentEndY > visibleEnd + UNREAD_END_TOLERANCE_PX && !replyEndIsVisible()) {
          setUnreadStart(start);
        }
      }
      if (replyEndIsVisible()) setUnreadStart(null);
    },
    onScroll(e) {
      const prevY = scrollY;
      const prevContentH = lastScrollContentH;
      const prevViewportH = viewportH;
      const prevDist =
        prevContentH > 0 && prevViewportH > 0
          ? Math.max(0, effectiveRealEndY(prevContentH) - (prevY + prevViewportH))
          : Infinity;
      scrollY = e.offset.y;
      lastScrollContentH = e.contentSize.height;
      if (e.size.height > 0) viewportH = e.size.height;
      if (contentEndY > 0 && lastScrollContentH >= contentEndY) {
        bottomInset = Math.min(96, Math.max(0, lastScrollContentH - contentEndY));
      }
      if (animatingToY !== null && Math.abs(scrollY - animatingToY) <= 4) {
        animatingToY = null;
        animGuardUntil = 0;
      }
      const dist =
        viewportH > 0
          ? Math.max(0, effectiveRealEndY(e.contentSize.height) - (scrollY + viewportH))
          : 0;
      // Orca / T3 Code: ignore shrinkage-induced clamps and active animated glides;
      // only detach on true upward scrolling when extent is unchanged.
      if (
        !isProgrammaticNow() &&
        isUnchangedExtentUpwardScroll({
          prevY,
          nextY: scrollY,
          prevContentHeight: prevContentH,
          nextContentHeight: e.contentSize.height,
          prevViewportHeight: prevViewportH,
          nextViewportHeight: viewportH,
        }) &&
        !shouldRepinAtBottom(dist)
      ) {
        detachForUserIntent();
        bumpPrevQuestionChip();
      } else if (
        !followBottom &&
        shouldRearmFollowOnScroll({
          prevDistanceFromBottom: prevDist,
          distanceFromBottom: dist,
        })
      ) {
        followBottom = true;
        userTouchedSinceAnchor = false;
        animatingToY = null;
        animGuardUntil = 0;
        setShowJumpPill(false);
        clearUnread();
      }
      updateJumpPill(e.contentSize.height);
      updateActiveTurn();
      saveCurrentScopePosition();
      if (replyEndIsVisible()) setUnreadStart(null);
    },
    onScrollDragStart() {
      detachForUserIntent();
    },
    onWheel(e) {
      const { deltaX, deltaY } = extractWheelDelta(e);
      if (
        shouldUnpinOnWheel({
          deltaX,
          deltaY,
          scrollHeight: Math.max(contentEndY, lastScrollContentH, viewportH + 10),
          clientHeight: viewportH,
        })
      ) {
        detachForUserIntent();
        return;
      }
      if (viewportH > 0) {
        const dist = Math.max(0, effectiveRealEndY() - (scrollY + viewportH));
        if (shouldRepinOnWheel({ deltaX, deltaY, distanceFromBottom: dist })) {
          followBottom = true;
          userTouchedSinceAnchor = false;
          setShowJumpPill(false);
          clearUnread();
        }
      }
    },
    spacerHeight: () => spacerHeightSig(),
    showJumpPill: () => showJumpPillSig(),
    activeTurnIndex: () => activeTurnIndexSig(),
    unreadStartIndex: () => unreadStartIndexSig(),
    unreadCount: (totalTurns: number) => {
      const start = unreadStartIndexSig();
      if (start === null || totalTurns <= start) return 0;
      return totalTurns - start;
    },
    syncTurnCount,
    clearUnread,
    prevQuestionAbove,
    dismissPrevQuestionForTurn,
    syncScope,
    scrollToTurn,
    scrollToTop,
    scrollBy,
    resetToBottom,
    anchorNewTurn,
    jumpToBottom,
    scrollToBottom(animated = false) {
      if (animated) jumpToBottom(true);
      else resetToBottom();
    },
    followIfPinned(animated = false) {
      if (followBottom && !userTouchedSinceAnchor) {
        revealEnd(animated);
      }
    },
    pauseForJump() {
      clearTimers();
      pendingAnchorScroll = false;
      animatingToY = null;
      animGuardUntil = 0;
      followLayoutUntil = 0;
      userTouchedSinceAnchor = true;
      followBottom = false;
    },
    dispose() {
      clearTimers();
      clearPrevQTimer();
      programmaticGuard.clear();
      animatingToY = null;
      animGuardUntil = 0;
      followLayoutUntil = 0;
      scrollEl = null;
      anchorEl = null;
      bottomEl = null;
    },
  };
}

function ChatNavButton(props: {
  testID?: string;
  label: () => string;
  up?: boolean;
  marked?: () => boolean;
  onPress: () => void;
}) {
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.label()}
      tooltip={<SipTooltip label={props.label} />}
      onPress={props.onPress}
      activeStyle={sipPressStyle(false, 0.96)}
      style={{ width: 26, height: 26, cursor: "pointer", ...sipButtonTransition() }}
      class="shrink-0 relative items-center justify-center rounded-full border border-border bg-card hover:bg-accent"
    >
      <Ico icon={props.up ? ChevronUp : ChevronDown} size={15} class="text-foreground" />
      <If when={props.marked?.()}>
        <View class="absolute rounded-full" style={{ top: 0, right: 0, width: 6, height: 6, backgroundColor: SIP_ACCENT.mark }} />
      </If>
    </View>
  );
}

/** 文字胶囊用于悬浮展示。已有工具栏的视图使用紧凑箭头，给正文让出整行。 */
export function AiScrollToBottomPill(props: {
  inline?: boolean;
  visible: () => boolean;
  streaming: () => boolean;
  unreadCount?: () => number;
  onPress: () => void;
  testID?: string;
}) {
  const unread = () => props.unreadCount?.() ?? 0;
  const label = () => {
    const n = unread();
    if (n > 0) return t("assistant.jumpUnread", { count: n });
    return props.streaming() ? t("assistant.jumpStreaming") : t("assistant.jumpLatest");
  };
  if (props.inline) {
    return (
      <If when={props.visible() || unread() > 0}>
        <ChatNavButton testID={props.testID} label={label} marked={() => props.streaming() || unread() > 0}
          onPress={props.onPress} />
      </If>
    );
  }
  return (
    <If when={props.visible() || unread() > 0}>
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 12,
          alignItems: "center",
          pointerEvents: "box-none",
        }}
      >
        <View
          testID={props.testID}
          role="button"
          focusable={false}
          accessibilityLabel={label()}
          onPress={props.onPress}
          activeStyle={sipPressStyle(false, 0.96)}
          style={{ cursor: "pointer", pointerEvents: "auto", ...sipButtonTransition() }}
          class="flex-row items-center gap-1.5 rounded-full border border-border bg-popover/95 hover:bg-accent px-3 py-1.5 shadow-sm"
        >
          <If when={props.streaming()}>
            <SipWorkingDot size={7} />
          </If>
          <If when={!props.streaming() && unread() > 0}>
            <View
              class="rounded-full"
              style={{ width: 6, height: 6, backgroundColor: SIP_ACCENT.mark }}
            />
          </If>
          <Text class="text-[11.5px] font-medium text-foreground">
            {label()}
          </Text>
          <Ico icon={ChevronDown} size={12} class="text-muted-foreground" />
        </View>
      </View>
    </If>
  );
}

/**
 * Cindy-inspired top floating chip pointing back to the current turn's user question
 * while scrolling up inside a long AI reply.
 */
export function AiPrevQuestionChip(props: {
  inline?: boolean;
  target: () => { turnIndex: number; preview: string } | null;
  onJump: (turnIndex: number) => void;
}) {
  const label = () => {
    const preview = props.target()?.preview;
    return preview ? t("assistant.jumpQuestionPreview", { text: preview }) : t("assistant.jumpQuestion");
  };
  if (props.inline) {
    return (
      <If when={props.target()}>
        {(tgt) => <ChatNavButton testID="ai-prev-question-chip" up label={label} onPress={() => props.onJump(tgt().turnIndex)} />}
      </If>
    );
  }
  return (
    <If when={props.target()}>
      {(tgt) => (
        <View
          style={{
            position: "absolute",
            top: 8,
            left: 16,
            right: 22,
            alignItems: "center",
            pointerEvents: "box-none",
          }}
        >
          <View
            testID="ai-prev-question-chip"
            role="button"
            focusable={false}
            onPress={() => props.onJump(tgt().turnIndex)}
            activeStyle={sipPressStyle(false, 0.96)}
            style={{ cursor: "pointer", pointerEvents: "auto", maxWidth: 280, ...sipButtonTransition() }}
            class="flex-row items-center gap-1.5 rounded-full border border-border bg-popover/95 hover:bg-accent px-2.5 py-1 shadow-sm"
          >
            <Ico icon={ChevronUp} size={11} class={`${SIP_ACCENT.icon} shrink-0`} />
            <Text class="text-[11px] font-medium text-foreground line-clamp-1">
              {label()}
            </Text>
          </View>
        </View>
      )}
    </If>
  );
}

/** Subtle horizontal hairline divider inserted before newly arrived replies while browsing history. */
export function AiNewRowsMarker() {
  return (
    <View
      testID="ai-new-rows-marker"
      class="flex-row items-center gap-2 py-1"
    >
      <View class="flex-1 bg-primary/35" style={{ height: 1 }} />
      <Text class="text-[10px] font-medium text-primary shrink-0">
        新回复
      </Text>
      <View class="flex-1 bg-primary/35" style={{ height: 1 }} />
    </View>
  );
}

/** Neutral inline card offering one-click continuation after Stop or cross-restart interruption. */
export function AiInterruptedContinueBanner(props: {
  message?: () => string;
  onContinue: () => void;
  onDismiss?: () => void;
}) {
  return (
    <View
      testID="ai-interrupted-continue"
      class="flex-row items-center justify-between gap-2 rounded-xl border border-border bg-secondary/75 px-3 py-2"
    >
      <Text class="text-[11.5px] text-muted-foreground flex-1 min-w-0 line-clamp-1">
        {props.message?.() ?? "上次回答未完成"}
      </Text>
      <View class="flex-row items-center gap-1.5 shrink-0">
        <View
          testID="ai-continue-btn"
          role="button"
          focusable={false}
          onPress={props.onContinue}
          style={{ cursor: "pointer", ...sipButtonTransition() }}
          class="flex-row items-center gap-1 rounded-lg bg-primary px-2.5 py-1 hover:opacity-90 active:opacity-75"
        >
          <Ico icon={Play} size={10} class="text-primary-foreground" />
          <Text class="text-[11px] font-medium text-primary-foreground">继续生成</Text>
        </View>
        <If when={Boolean(props.onDismiss)}>
          <View
            role="button"
            focusable={false}
            accessibilityLabel="忽略"
            onPress={() => props.onDismiss?.()}
            style={{ cursor: "pointer" }}
            class="h-6 w-6 rounded-md items-center justify-center hover:bg-accent active:opacity-75"
          >
            <Ico icon={X} size={11.5} class="text-muted-foreground" />
          </View>
        </If>
      </View>
    </View>
  );
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(tokens >= 100_000 ? 0 : 1)}k`;
  return String(tokens);
}

/** Orca-inspired 16px Canvas context usage ring with delayed hover detail card. */
export function AiContextUsageRing(props: {
  usage?: () => ChatContextUsage | null;
  onClearChat?: () => void;
}) {
  const anchor = popupAnchor();
  const open = signal(false);
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  let lastEscRing = escapeDismissTick();

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscRing) {
      lastEscRing = t;
      open.set(false);
    }
  });

  cleanup(() => {
    if (hoverTimer) clearTimeout(hoverTimer);
  });

  const ringColor = (level: ChatContextUsage["level"]) =>
    level === "high" ? "#DC2626" : level === "warm" ? "#D97706" : SIP_ACCENT.mark;

  return (
    <If when={props.usage?.() && ((props.usage?.()?.turnCount ?? 0) > 0 || (props.usage?.()?.ratio ?? 0) >= 0.15) ? props.usage?.() : null}>
      {(u) => {
        const pct = () => Math.max(1, Math.round(u().ratio * 100));
        return (
          <View class="relative" style={{ flexShrink: 0 }}>
            <View
              ref={anchor.ref}
              testID="ai-context-usage-ring"
              role="button"
              focusable={false}
              accessibilityLabel={`上下文占用约 ${pct()}%`}
              onMouseEnter={() => {
                if (hoverTimer) clearTimeout(hoverTimer);
                hoverTimer = setTimeout(() => {
                  hoverTimer = null;
                  open.set(true);
                }, 150);
              }}
              onMouseLeave={() => {
                if (hoverTimer) {
                  clearTimeout(hoverTimer);
                  hoverTimer = null;
                }
                hoverTimer = setTimeout(() => {
                  hoverTimer = null;
                  open.set(false);
                }, 120);
              }}
              onPress={() => open.update((v) => !v)}
              style={{ cursor: "pointer" }}
              class="w-6 h-6 rounded-full items-center justify-center hover:bg-accent active:opacity-75"
            >
              <Canvas
                style={{ width: 16, height: 16 }}
                draw={(cx) => {
                  const stroke = 2;
                  const c = 8;
                  const r = 6;
                  cx.lineCap = "round";
                  cx.lineWidth = stroke;
                  cx.strokeStyle = "rgba(128,128,128,0.28)";
                  cx.beginPath();
                  cx.arc(c, c, r, 0, Math.PI * 2);
                  cx.stroke();
                  const sweep = Math.max(0.18, Math.min(1, u().ratio)) * Math.PI * 2;
                  cx.strokeStyle = ringColor(u().level);
                  cx.beginPath();
                  cx.arc(c, c, r, -Math.PI / 2, -Math.PI / 2 + sweep);
                  cx.stroke();
                }}
              />
            </View>
            <If when={open()}>
              <Popup anchor={anchor} close={() => open.set(false)} above align="end">
                <SipPopoverCard testID="ai-context-usage-popover" class="p-3 gap-2" style={{ width: 224 }}>
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class="text-[11.5px] font-semibold text-foreground">
                      上下文估算
                    </Text>
                    <Text
                      class="text-[11px] font-medium"
                      style={{ color: ringColor(u().level), fontVariant: ["tabular-nums"] }}
                    >
                      {`${pct()}%`}
                    </Text>
                  </View>
                  <View class="rounded-full bg-muted overflow-hidden" style={{ height: 4 }}>
                    <View
                      class="rounded-full"
                      style={{
                        height: 4,
                        width: `${Math.max(4, Math.min(100, Math.round(u().ratio * 100)))}%`,
                        backgroundColor: ringColor(u().level),
                      }}
                    />
                  </View>
                  <View class="gap-1">
                    <View class="flex-row items-center justify-between">
                      <Text class="text-[10.5px] text-muted-foreground">总计 / 上限</Text>
                      <Text class="text-[10.5px] font-mono text-foreground">
                        {`≈ ${formatCompactTokens(u().totalTokens)} / ${formatCompactTokens(u().limitTokens)}`}
                      </Text>
                    </View>
                    <View class="flex-row items-center justify-between">
                      <Text class="text-[10.5px] text-muted-foreground">正文背景</Text>
                      <Text class="text-[10.5px] font-mono text-muted-foreground">
                        {formatCompactTokens(u().sourceTokens)}
                      </Text>
                    </View>
                    <View class="flex-row items-center justify-between">
                      <Text class="text-[10.5px] text-muted-foreground">{`对话历史（${u().turnCount} 条）`}</Text>
                      <Text class="text-[10.5px] font-mono text-muted-foreground">
                        {formatCompactTokens(u().historyTokens)}
                      </Text>
                    </View>
                  </View>
                  <If when={u().ratio >= 0.75 && Boolean(props.onClearChat)}>
                    <View
                      role="button"
                      focusable={false}
                      onPress={() => {
                        open.set(false);
                        props.onClearChat?.();
                      }}
                      style={{ cursor: "pointer" }}
                      class="mt-0.5 rounded-lg border border-border bg-secondary hover:bg-accent py-1.5 items-center active:opacity-75"
                    >
                      <Text class="text-[11px] font-medium text-foreground">
                        开启新对话
                      </Text>
                    </View>
                  </If>
                </SipPopoverCard>
              </Popup>
            </If>
          </View>
        );
      }}
    </If>
  );
}

/**
 * Orca/Cindy-inspired ultra-slim floating right-edge tick rail for multi-turn Q&A jumping.
 * Supports wheel scrubbing across turns and an inline question-filter popup.
 */
export function AiMessageNavRail(props: {
  items: () => ReadonlyArray<{ turnIndex: number; label: string }>;
  activeTurnIndex: () => number | null;
  onJump: (turnIndex: number) => void;
  testID?: string;
}) {
  const filterAnchor = popupAnchor();
  const filterOpen = signal(false);
  const filterQuery = signal("");
  let wheelAccum = 0;

  const formatPreview = (raw: string, pos: number) => {
    const preset = summarizeBuiltInPrompt(raw || "");
    const clean = (preset ? preset.label : raw || "").replace(/\s+/g, " ").trim();
    return `Q${pos + 1} · ${clean.length > 34 ? `${clean.slice(0, 34)}…` : clean}`;
  };

  const filteredItems = computed(() => {
    const q = filterQuery().trim().toLowerCase();
    const list = props.items();
    return list
      .map((item, pos) => ({ ...item, pos }))
      .filter((item) => {
        if (!q) return true;
        return item.label.toLowerCase().includes(q) || `q${item.pos + 1}`.includes(q);
      });
  });

  function handleRailWheel(e: WheelEvent) {
    const list = props.items();
    if (list.length < 2) return;
    const { deltaY } = extractWheelDelta(e);
    if (Math.abs(deltaY) < 0.5) return;
    wheelAccum += deltaY;
    if (Math.abs(wheelAccum) < 28) return;
    const dir = wheelAccum > 0 ? 1 : -1;
    wheelAccum = 0;
    const curActive = props.activeTurnIndex();
    const curPos = curActive === null ? 0 : Math.max(0, list.findIndex((x) => x.turnIndex === curActive));
    const nextPos = Math.max(0, Math.min(list.length - 1, curPos + dir));
    const target = list[nextPos];
    if (target) props.onJump(target.turnIndex);
  }

  return (
    <If when={props.items().length >= 2}>
      <View
        testID={props.testID ?? "ai-message-nav-rail"}
        onWheel={handleRailWheel}
        style={{
          position: "absolute",
          right: 2,
          top: 12,
          bottom: 44,
          justifyContent: "center",
          alignItems: "flex-end",
          pointerEvents: "box-none",
        }}
      >
        <View
          class="gap-1 py-2 px-1 rounded-full"
          style={{ pointerEvents: "auto", alignItems: "flex-end" }}
        >
          <If when={props.items().length >= 4}>
          <View class="relative">
            <View
              ref={filterAnchor.ref}
              testID="ai-rail-filter-trigger"
              role="button"
              focusable={false}
              accessibilityLabel="筛选我的提问"
              tooltip={<SipTooltip label="筛选我的提问" placement="left" />}
              onPress={() => {
                filterQuery.set("");
                filterOpen.update((v) => !v);
              }}
              style={{ cursor: "pointer" }}
              class="w-5 h-5 rounded-full items-center justify-center hover:bg-accent active:opacity-75 mb-0.5"
            >
              <Ico icon={Search} size={10} class="text-muted-foreground" />
            </View>
            <If when={filterOpen()}>
              <Popup anchor={filterAnchor} close={() => filterOpen.set(false)} align="end">
                <SipPopoverCard testID="ai-rail-filter-popover" class="p-2 gap-1.5" style={{ width: 240, maxHeight: 280 }}>
                  <View class="flex-row items-center gap-1.5 rounded-lg border border-border bg-secondary/60 px-2 py-1">
                    <Ico icon={Search} size={11} class="text-muted-foreground shrink-0" />
                    <Input
                      autoFocus
                      value={filterQuery()}
                      placeholder="筛选我的提问…"
                      onChange={(e) => filterQuery.set(e.value)}
                      class="flex-1 min-w-0 text-[11.5px] text-foreground"
                      style={{ height: 20 }}
                    />
                  </View>
                  <Scroll style={{ maxHeight: 210 }} contentClass="gap-0.5">
                    <If
                      when={filteredItems().length > 0}
                      else={
                        <Text class="px-2 py-3 text-center text-[11px] text-muted-foreground">
                          没有匹配的提问
                        </Text>
                      }
                    >
                      <Each of={filteredItems()}>
                        {(entry) => (
                          <View
                            role="button"
                            focusable={false}
                            style={{ cursor: "pointer" }}
                            onPress={() => {
                              filterOpen.set(false);
                              props.onJump(entry().turnIndex);
                            }}
                            class="rounded-lg px-2 py-1.5 hover:bg-accent active:opacity-75"
                          >
                            <Text class="text-[11.5px] text-foreground line-clamp-2">
                              {formatPreview(entry().label, entry().pos)}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </If>
                  </Scroll>
                </SipPopoverCard>
              </Popup>
            </If>
          </View>
          </If>
          <Each of={[...props.items()]}>
            {(item, pos) => {
              const active = () => props.activeTurnIndex() === item().turnIndex;
              const preview = () => formatPreview(item().label, pos());
              return (
                <View
                  role="button"
                  focusable={false}
                  accessibilityLabel={preview()}
                  onPress={() => props.onJump(item().turnIndex)}
                  tooltip={<SipTooltip label={preview} placement="left" />}
                  style={{ cursor: "pointer", paddingTop: 3, paddingBottom: 3, paddingLeft: 6, paddingRight: 3 }}
                  class="items-end justify-center active:opacity-75"
                >
                  <View
                    class="rounded-full"
                    style={{
                      width: active() ? 14 : 7,
                      height: 3,
                      backgroundColor: active() ? SIP_ACCENT.mark : "rgba(128,128,128,0.42)",
                    }}
                  />
                </View>
              );
            }}
          </Each>
        </View>
      </View>
    </If>
  );
}

export interface AiAnswerSelection {
  text: string;
  pageBounds: Bounds;
}

export interface AiAnswerSelectionState {
  selection: () => AiAnswerSelection | null;
  onSelectionChange: (e: {
    text: string;
    pageBounds?: Bounds | null;
    dragging: boolean;
  }) => void;
  onPillMouseEnter: () => void;
  onPillMouseLeave: () => void;
  onPillPressDown: () => void;
  dismiss: () => void;
  dispose: () => void;
}

/**
 * Shared selection controller for AI answer `TextView` floating pills.
 *
 * Clicking a button inside `<Overlay>` causes the underlying `TextView` to lose
 * focus and emit an empty `onSelectionChange` on `mouseDown` before `onPress`
 * fires on `mouseUp`. Deferring clears and locking while hovered/pressed keeps
 * the pill mounted so 引用追问 / 存笔记 / 复制 reliably receive their clicks.
 */
export function createAiAnswerSelectionState(
  dismissDelayMs = 260,
): AiAnswerSelectionState {
  const current = signal<AiAnswerSelection | null>(null);
  let hovered = false;
  let interacting = false;
  let pendingClearAfterLeave = false;
  let dismissTimer: ReturnType<typeof setTimeout> | null = null;

  function cancelDismissTimer() {
    if (dismissTimer) {
      clearTimeout(dismissTimer);
      dismissTimer = null;
    }
  }

  function dismiss() {
    cancelDismissTimer();
    hovered = false;
    interacting = false;
    pendingClearAfterLeave = false;
    current.set(null);
  }

  function scheduleDismiss() {
    cancelDismissTimer();
    dismissTimer = setTimeout(() => {
      dismissTimer = null;
      if (!hovered && !interacting) {
        dismiss();
      }
    }, dismissDelayMs);
  }

  function onSelectionChange(e: {
    text: string;
    pageBounds?: Bounds | null;
    dragging: boolean;
  }) {
    if (e.dragging) return;
    const text = (e.text || "").trim();
    if (text.length >= 2 && e.pageBounds) {
      cancelDismissTimer();
      interacting = false;
      pendingClearAfterLeave = false;
      current.set({ text, pageBounds: e.pageBounds });
      return;
    }
    if (!current()) return;
    if (hovered || interacting) {
      pendingClearAfterLeave = true;
      return;
    }
    scheduleDismiss();
  }

  function onPillMouseEnter() {
    hovered = true;
    cancelDismissTimer();
  }

  function onPillMouseLeave() {
    hovered = false;
    interacting = false;
    if (pendingClearAfterLeave && current()) {
      scheduleDismiss();
    }
  }

  function onPillPressDown() {
    interacting = true;
    cancelDismissTimer();
  }

  return {
    selection: current,
    onSelectionChange,
    onPillMouseEnter,
    onPillMouseLeave,
    onPillPressDown,
    dismiss,
    dispose: cancelDismissTimer,
  };
}

/**
 * Cindy-inspired floating selection pill over AI answers:
 * Quote & follow up, save snippet to note, or copy selection.
 */
export function AiAnswerSelectionPill(props: {
  state: AiAnswerSelectionState;
  onQuoteAsk: (text: string) => void;
  onSaveNote?: (text: string) => void;
}) {
  cleanup(() => props.state.dispose());
  return (
    <If when={props.state.selection()}>
      {(sel) => (
        <Overlay
          anchor={sel().pageBounds}
          placement="top"
          align="center"
          offset={8}
          margin={10}
          onPressOutside={props.state.dismiss}
          onCancel={props.state.dismiss}
        >
          <View
            onMouseEnter={props.state.onPillMouseEnter}
            onMouseLeave={props.state.onPillMouseLeave}
          >
            <SipPopoverCard testID="ai-answer-selection-pill" class="flex-row items-center gap-0.5 p-1 rounded-full">
              <View
                testID="ai-selection-quote"
                role="button"
                focusable={false}
                style={{ cursor: "pointer" }}
                onPressDown={props.state.onPillPressDown}
                onPress={() => {
                  const txt = sel().text;
                  props.state.dismiss();
                  props.onQuoteAsk(txt);
                }}
                class="flex-row items-center gap-1 rounded-full px-2.5 py-1 hover:bg-accent active:opacity-75"
              >
                <Ico icon={Quote} size={11} class={SIP_ACCENT.icon} />
                <Text class="text-[11.5px] font-medium text-foreground">引用追问</Text>
              </View>
              <If when={Boolean(props.onSaveNote)}>
                <View
                  testID="ai-selection-save-note"
                  role="button"
                  focusable={false}
                  style={{ cursor: "pointer" }}
                  onPressDown={props.state.onPillPressDown}
                  onPress={() => {
                    const txt = sel().text;
                    props.state.dismiss();
                    props.onSaveNote?.(txt);
                  }}
                  class="flex-row items-center gap-1 rounded-full px-2.5 py-1 hover:bg-accent active:opacity-75"
                >
                  <Ico icon={BookMarked} size={11} class="text-muted-foreground" />
                  <Text class="text-[11.5px] font-medium text-foreground">存笔记</Text>
                </View>
              </If>
              <View
                testID="ai-selection-copy"
                role="button"
                focusable={false}
                style={{ cursor: "pointer" }}
                onPressDown={props.state.onPillPressDown}
                onPress={() => {
                  const txt = sel().text;
                  props.state.dismiss();
                  void Clipboard.write({ text: txt })
                    .then(() => notify("已复制选中内容"))
                    .catch(() => notify("复制失败", "error"));
                }}
                class="flex-row items-center gap-1 rounded-full px-2 py-1 hover:bg-accent active:opacity-75"
              >
                <Ico icon={Copy} size={11} class="text-muted-foreground" />
                <Text class="text-[11.5px] text-muted-foreground">复制</Text>
              </View>
            </SipPopoverCard>
          </View>
        </Overlay>
      )}
    </If>
  );
}

/** Orca-inspired lightweight in-chat search bar pinned over the top of the scroll area. */
export function AiChatFindBar(props: {
  open: () => boolean;
  query: () => string;
  onQueryChange: (q: string) => void;
  matchCount: () => number;
  activeIndex: () => number;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  testID?: string;
}) {
  return (
    <If when={props.open()}>
      <View
        testID={props.testID ?? "ai-chat-find-bar"}
        style={{
          position: "absolute",
          top: 8,
          left: 10,
          right: 10,
        }}
        class="flex-row items-center gap-1.5 rounded-xl border border-border bg-popover/95 px-2.5 py-1.5 shadow-md"
      >
        <Ico icon={Search} size={12.5} class="text-muted-foreground shrink-0" />
        <Input
          autoFocus
          value={props.query()}
          placeholder="搜索当前对话…"
          onChange={(e) => props.onQueryChange(e.value)}
          onSubmit={() => {
            if (props.matchCount() > 0) props.onNext();
          }}
          class="flex-1 min-w-0 text-[12px] text-foreground"
          style={{ height: 22 }}
        />
        <If when={props.query().trim().length > 0}>
          <Text
            class="text-[10.5px] text-muted-foreground shrink-0"
            style={{ fontVariant: ["tabular-nums"] }}
          >
            {props.matchCount() > 0 ? `${props.activeIndex() + 1}/${props.matchCount()}` : "无匹配"}
          </Text>
        </If>
        <View
          role="button"
          focusable={false}
          accessibilityLabel="上一处"
          onPress={() => {
            if (props.matchCount() > 0) props.onPrev();
          }}
          style={{ cursor: props.matchCount() > 0 ? "pointer" : "default", opacity: props.matchCount() > 0 ? 1 : 0.4 }}
          class="h-6 w-6 rounded-md items-center justify-center hover:bg-accent active:opacity-75"
        >
          <Ico icon={ChevronUp} size={12.5} class="text-muted-foreground" />
        </View>
        <View
          role="button"
          focusable={false}
          accessibilityLabel="下一处"
          onPress={() => {
            if (props.matchCount() > 0) props.onNext();
          }}
          style={{ cursor: props.matchCount() > 0 ? "pointer" : "default", opacity: props.matchCount() > 0 ? 1 : 0.4 }}
          class="h-6 w-6 rounded-md items-center justify-center hover:bg-accent active:opacity-75"
        >
          <Ico icon={ChevronDown} size={12.5} class="text-muted-foreground" />
        </View>
        <View
          role="button"
          focusable={false}
          accessibilityLabel="关闭搜索"
          onPress={props.onClose}
          style={{ cursor: "pointer" }}
          class="h-6 w-6 rounded-md items-center justify-center hover:bg-accent active:opacity-75"
        >
          <Ico icon={X} size={12.5} class="text-muted-foreground" />
        </View>
      </View>
    </If>
  );
}

/** Cindy-inspired queued follow-up tray rendered directly above AiUnifiedComposer. */
export function AiComposerQueueTray(props: {
  items: () => QueuedChatPrompt[];
  paused: () => boolean;
  onResume: () => void;
  onClear: () => void;
  onEdit: (id: string) => void;
  onMoveUp: (id: string) => void;
  onRemove: (id: string) => void;
  onSendNow?: (id: string) => void;
}) {
  return (
    <If when={props.items().length > 0}>
      <View
        testID="ai-composer-queue-tray"
        class="mx-3 mb-0.5 mt-1 rounded-xl border border-border bg-card/90 p-2 gap-1.5"
      >
        <View class="flex-row items-center justify-between gap-2 px-1">
          <Text class="text-[10.5px] font-medium text-muted-foreground">
            {props.paused()
              ? `已暂停队列 · ${props.items().length} 条待发送`
              : `待发送队列 · ${props.items().length} 条（完成后自动发送）`}
          </Text>
          <View class="flex-row items-center gap-1.5 shrink-0">
            <If when={props.paused()}>
              <View
                role="button"
                focusable={false}
                style={{ cursor: "pointer" }}
                onPress={props.onResume}
                class="rounded-md bg-primary px-2 py-0.5 active:opacity-75"
              >
                <Text class="text-[10px] font-medium text-primary-foreground">继续发送</Text>
              </View>
            </If>
            <View
              role="button"
              focusable={false}
              style={{ cursor: "pointer" }}
              onPress={props.onClear}
              class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
            >
              <Text class="text-[10px] text-muted-foreground">清空</Text>
            </View>
          </View>
        </View>
        <Each of={props.items()}>
          {(entry, idx) => (
            <View class="flex-row items-center justify-between gap-2 rounded-lg bg-secondary/75 px-2.5 py-1.5">
              <View class="flex-1 min-w-0 gap-0.5">
                <If when={Boolean(entry().quote)}>
                  <Text class="text-[10px] text-muted-foreground line-clamp-1">
                    引用：{clampQuotePreview(entry().quote ?? "", 40)}
                  </Text>
                </If>
                <Text class="text-[11.5px] text-foreground line-clamp-1">
                  {entry().text}
                </Text>
              </View>
              <View class="flex-row items-center gap-0.5 shrink-0">
                <If when={Boolean(props.onSendNow)}>
                  <View
                    testID="ai-queue-send-now"
                    role="button"
                    focusable={false}
                    style={{ cursor: "pointer" }}
                    tooltip={<SipTooltip label="打断当前回复并立即发送" />}
                    onPress={() => props.onSendNow?.(entry().id)}
                    class="h-6 w-6 rounded-md items-center justify-center hover:bg-accent active:opacity-75"
                  >
                    <Ico icon={Zap} size={11} class={SIP_ACCENT.icon} />
                  </View>
                </If>
                <If when={idx() > 0}>
                  <View
                    role="button"
                    focusable={false}
                    style={{ cursor: "pointer" }}
                    tooltip={<SipTooltip label="上移优先发送" />}
                    onPress={() => props.onMoveUp(entry().id)}
                    class="h-6 w-6 rounded-md items-center justify-center hover:bg-accent active:opacity-75"
                  >
                    <Ico icon={ChevronUp} size={11.5} class="text-muted-foreground" />
                  </View>
                </If>
                <View
                  role="button"
                  focusable={false}
                  style={{ cursor: "pointer" }}
                  tooltip={<SipTooltip label="放回输入框编辑" />}
                  onPress={() => props.onEdit(entry().id)}
                  class="h-6 w-6 rounded-md items-center justify-center hover:bg-accent active:opacity-75"
                >
                  <Ico icon={PenLine} size={11} class="text-muted-foreground" />
                </View>
                <View
                  role="button"
                  focusable={false}
                  style={{ cursor: "pointer" }}
                  tooltip={<SipTooltip label="移除" />}
                  onPress={() => props.onRemove(entry().id)}
                  class="h-6 w-6 rounded-md items-center justify-center hover:bg-accent active:opacity-75"
                >
                  <Ico icon={X} size={11.5} class="text-muted-foreground" />
                </View>
              </View>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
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

let answerTtsSeq = 0;

/** Minimal, industry-standard Answer Action Bar: icon-only utilities | divider | 1-click diagram & video icons | unified `⋯` overflow menu on left, muted model label on right. */
export function AiAnswerActionBar(props: {
  modelLabel?: () => string;
  content: () => string;
  drawing?: () => boolean;
  imageRatio?: () => ImageAspectRatio;
  imageStyle?: () => InfographicStyleId;
  onDrawDiagram?: () => void;
  onCustomizeDiagram?: () => void;
  videoGenerating?: () => boolean;
  suggestVideo?: () => boolean;
  onGenerateVideo?: () => void;
  onRegenerate?: () => void;
  saved?: () => boolean;
  onSaveNote?: () => void;
  onSaveAnswerOnly?: () => void;
  onAppendDocNote?: () => void;
  onEnterMultiSelect?: () => void;
  onSaveAllChat?: () => void;
  readAloudOwnerId?: () => string;
  speechContent?: () => string;
}) {
  const copied = signal(false);
  const moreAnchor = popupAnchor();
  const moreMenuOpen = signal(false);
  let lastEscBar = escapeDismissTick();

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscBar) {
      lastEscBar = t;
      moreMenuOpen.set(false);
    }
  });

  // 没有指定朗读归属的操作栏用本条回答自己的编号，交给后台连播与迷你朗读条识别。
  const fallbackTtsOwner = `ai-answer:${++answerTtsSeq}`;
  const answerTtsOwner = () => props.readAloudOwnerId?.() || fallbackTtsOwner;

  const hasNoteDropdown = computed(() =>
    Boolean(
      props.onSaveAnswerOnly ||
        props.onAppendDocNote ||
        props.onEnterMultiSelect ||
        props.onSaveAllChat
    )
  );
  const hasCreationTools = computed(() =>
    Boolean(props.onDrawDiagram || props.onGenerateVideo)
  );
  const hasMoreMenu = computed(() =>
    Boolean(props.onCustomizeDiagram || hasNoteDropdown())
  );

  function handleCopy() {
    const cleaned = formatCleanCopyText(props.content()) || props.content();
    void Clipboard.write({ text: cleaned });
    copied.set(true);
    notify("已复制回答内容");
    setTimeout(() => copied.set(false), 1600);
  }

  const drawTooltip = () => {
    const stLabel = props.imageStyle ? getImageStylePreset(props.imageStyle()).label : "";
    const r = props.imageRatio?.() ?? "";
    if (stLabel && r) return `生成信息图（默认：${stLabel} · ${r}）`;
    if (stLabel) return `生成信息图（默认：${stLabel}）`;
    return "生成信息图";
  };

  return (
    <View class="flex-row items-center justify-between gap-2 pt-1.5 border-t border-border/70">
      <View class="flex-row items-center gap-0.5" style={{ flexShrink: 0 }}>
        {/* Group 1: High-frequency message utilities (icon-only, 26×26, zero jitter) */}
        <View
          onPress={handleCopy}
          role="button"
          accessibilityLabel={copied() ? "已复制" : "复制回答"}
          activeStyle={sipPressStyle(false, 0.94)}
          style={{ width: 26, height: 26, cursor: "pointer", ...sipButtonTransition() }}
          class="items-center justify-center rounded-md hover:bg-accent"
        >
          <SipTooltip label={() => (copied() ? "已复制" : "复制回答")} />
          <Ico
            icon={copied() ? Check : Copy}
            size={13}
            class={copied() ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"}
          />
        </View>

        <If when={Boolean(props.onSaveNote)}>
          <View
            testID="ai-save-note-btn"
            onPress={() => props.onSaveNote?.()}
            role="button"
            accessibilityLabel={props.saved?.() ? "已存为笔记" : "存为笔记"}
            activeStyle={sipPressStyle(false, 0.94)}
            style={{ width: 26, height: 26, cursor: "pointer", ...sipButtonTransition() }}
            class="items-center justify-center rounded-md hover:bg-accent"
          >
            <SipTooltip label={() => (props.saved?.() ? "已存为笔记" : "存为笔记")} />
            <Ico
              icon={props.saved?.() ? Check : BookMarked}
              size={13}
              class={
                props.saved?.()
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-muted-foreground"
              }
            />
          </View>
        </If>

        <AnswerSpeechButton
          ownerId={answerTtsOwner}
          content={() => props.speechContent?.() ?? props.content()}
        />

        <If when={Boolean(props.onRegenerate)}>
          <View
            onPress={() => props.onRegenerate?.()}
            role="button"
            accessibilityLabel="重新生成"
            activeStyle={sipPressStyle(false, 0.94)}
            style={{ width: 26, height: 26, cursor: "pointer", ...sipButtonTransition() }}
            class="items-center justify-center rounded-md hover:bg-accent"
          >
            <SipTooltip label="重新生成" />
            <Ico icon={RotateCcw} size={13} class="text-muted-foreground" />
          </View>
        </If>

        {/* Subtle divider between utilities and creative generation */}
        <If when={hasCreationTools()}>
          <View class="w-px h-3.5 bg-border mx-1" />
        </If>

        {/* Group 2: Creative outputs (icon-only, expand compact label only while running) */}
        <If when={Boolean(props.onDrawDiagram)}>
          <View
            onPress={() => {
              if (!props.drawing?.()) props.onDrawDiagram?.();
            }}
            role="button"
            accessibilityLabel={props.drawing?.() ? "绘图中…" : "画信息图"}
            activeStyle={sipPressStyle(false, 0.94)}
            style={{
              height: 26,
              minWidth: 26,
              cursor: props.drawing?.() ? "default" : "pointer",
              opacity: props.drawing?.() ? 0.72 : 1,
              ...sipButtonTransition(),
            }}
            class="flex-row items-center justify-center gap-1 rounded-md px-1.5 hover:bg-accent"
          >
            <SipTooltip label={drawTooltip} />
            <If
              when={Boolean(props.drawing?.())}
              else={<Ico icon={ImageIcon} size={13.5} class="text-muted-foreground" />}
            >
              <SipSpinner size={11} color={SIP_ACCENT.mark} />
            </If>
            <If when={Boolean(props.drawing?.())}>
              <Text class={`text-[10px] ${SIP_ACCENT.text}`}>绘图中</Text>
            </If>
          </View>
        </If>

        <If when={Boolean(props.onGenerateVideo)}>
          <View
            onPress={() => {
              if (!props.videoGenerating?.()) props.onGenerateVideo?.();
            }}
            role="button"
            accessibilityLabel={props.videoGenerating?.() ? "制片中…" : "制作讲解视频"}
            activeStyle={sipPressStyle(false, 0.94)}
            style={{
              height: 26,
              minWidth: 26,
              cursor: props.videoGenerating?.() ? "default" : "pointer",
              opacity: props.videoGenerating?.() ? 0.72 : 1,
              ...sipButtonTransition(),
            }}
            class="flex-row items-center justify-center gap-1 rounded-md px-1.5 hover:bg-accent"
          >
            <SipTooltip
              label={() =>
                props.suggestVideo?.() ? "适合做成讲解视频，点击配置" : "制作讲解视频"
              }
            />
            <If
              when={Boolean(props.videoGenerating?.())}
              else={
                <Ico
                  icon={Clapperboard}
                  size={13.5}
                  class={props.suggestVideo?.() ? SIP_ACCENT.icon : "text-muted-foreground"}
                />
              }
            >
              <SipSpinner size={11} color={SIP_ACCENT.mark} />
            </If>
            <If when={Boolean(props.videoGenerating?.())}>
              <Text class={`text-[10px] ${SIP_ACCENT.text}`}>制片中</Text>
            </If>
          </View>
        </If>

        {/* Group 3: Unified overflow menu `⋯` (style dialog + note save actions) */}
        <If when={hasMoreMenu()}>
          <View class="relative">
            <View
              ref={moreAnchor.ref}
              testID="ai-save-note-more"
              onPress={() => moreMenuOpen.update((v) => !v)}
              role="button"
              accessibilityLabel="更多操作"
              style={{ width: 26, height: 26, cursor: "pointer", ...sipButtonTransition() }}
              class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
            >
              <SipTooltip
                label={() =>
                  props.onCustomizeDiagram ? "更多操作（选风格画图 / 存笔记）" : "更多操作（存笔记）"
                }
              />
              <Ico icon={Ellipsis} size={13.5} class="text-muted-foreground" />
            </View>
            <If when={moreMenuOpen()}>
              <Popup anchor={moreAnchor} close={() => moreMenuOpen.set(false)} above>
                <SipPopoverCard class="p-1.5 gap-0.5" style={{ width: 212 }}>
                  <If when={Boolean(props.onCustomizeDiagram)}>
                    <View
                      role="button"
                      style={{ cursor: "pointer" }}
                      onPress={() => {
                        moreMenuOpen.set(false);
                        props.onCustomizeDiagram?.();
                      }}
                      class="flex-row items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                    >
                      <View class="flex-row items-center gap-2 min-w-0">
                        <Ico icon={Palette} size={12} class={SIP_ACCENT.icon} />
                        <Text class="text-[11.5px] text-foreground">选风格画信息图…</Text>
                      </View>
                      <If when={Boolean(props.imageStyle)}>
                        <Text class="text-[10px] text-muted-foreground shrink-0">
                          {getImageStylePreset(props.imageStyle!()).label}
                        </Text>
                      </If>
                    </View>
                  </If>
                  <If when={Boolean(props.onCustomizeDiagram) && hasNoteDropdown()}>
                    <View class="my-1 border-t border-border" />
                  </If>
                  <If when={Boolean(props.onSaveNote)}>
                    <View
                      role="button"
                      style={{ cursor: "pointer" }}
                      onPress={() => {
                        moreMenuOpen.set(false);
                        props.onSaveNote?.();
                      }}
                      class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                    >
                      <Ico icon={BookMarked} size={12} class="text-muted-foreground" />
                      <Text class="text-[11.5px] text-foreground">存本轮问答</Text>
                    </View>
                  </If>
                  <If when={Boolean(props.onSaveAnswerOnly)}>
                    <View
                      role="button"
                      style={{ cursor: "pointer" }}
                      onPress={() => {
                        moreMenuOpen.set(false);
                        props.onSaveAnswerOnly?.();
                      }}
                      class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                    >
                      <Ico icon={FileText} size={12} class="text-muted-foreground" />
                      <Text class="text-[11.5px] text-foreground">仅存本条回答</Text>
                    </View>
                  </If>
                  <If when={Boolean(props.onAppendDocNote)}>
                    <View
                      role="button"
                      style={{ cursor: "pointer" }}
                      onPress={() => {
                        moreMenuOpen.set(false);
                        props.onAppendDocNote?.();
                      }}
                      class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                    >
                      <Ico icon={PenLine} size={12} class="text-muted-foreground" />
                      <Text class="text-[11.5px] text-foreground">追加到本篇笔记</Text>
                    </View>
                  </If>
                  <If when={Boolean(props.onEnterMultiSelect || props.onSaveAllChat)}>
                    <View class="my-1 border-t border-border" />
                  </If>
                  <If when={Boolean(props.onEnterMultiSelect)}>
                    <View
                      role="button"
                      style={{ cursor: "pointer" }}
                      onPress={() => {
                        moreMenuOpen.set(false);
                        props.onEnterMultiSelect?.();
                      }}
                      class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                    >
                      <Ico icon={Check} size={12} class={SIP_ACCENT.icon} />
                      <Text class="text-[11.5px] text-foreground">多选存为笔记…</Text>
                    </View>
                  </If>
                  <If when={Boolean(props.onSaveAllChat)}>
                    <View
                      role="button"
                      style={{ cursor: "pointer" }}
                      onPress={() => {
                        moreMenuOpen.set(false);
                        props.onSaveAllChat?.();
                      }}
                      class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                    >
                      <Ico icon={Layers} size={12} class="text-muted-foreground" />
                      <Text class="text-[11.5px] text-foreground">整理整段对话为笔记</Text>
                    </View>
                  </If>
                </SipPopoverCard>
              </Popup>
            </If>
          </View>
        </If>
      </View>

      <Text class="text-[10px] font-mono text-muted-foreground/75 line-clamp-1 flex-1 min-w-0 text-right">
        {props.modelLabel?.() || "AI"}
      </Text>
    </View>
  );
}

/**
 * WeChat-style selectable chat message row:
 * - Normal mode: clean layout with right-click custom context menu (存为笔记 / 多选存笔记 / 复制内容)
 * - Multi-select mode: circular left-gutter checkbox + soft rounded tint (no left accent bar),
 *   click anywhere on the row to toggle, Shift+click for range select.
 */
export function AiSelectableMessageRow(props: {
  selecting: () => boolean;
  selected: () => boolean;
  highlighted?: () => boolean;
  onToggle: (shift: boolean) => void;
  onContextSaveSingle?: () => void;
  onContextEdit?: () => void;
  onContextRewind?: () => void;
  rewindFollowingCount?: () => number;
  onContextMultiSelect: () => void;
  onContextCopy: () => void;
  rowRef?: (r: ViewRef | null) => void;
  onLayout?: (e: { bounds: Bounds }) => void;
  class?: string;
  children?: unknown;
}) {
  const ctxPos = signal<Point | null>(null);
  const rewindConfirmPos = signal<Point | null>(null);
  let lastEscCtx = escapeDismissTick();

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscCtx) {
      lastEscCtx = t;
      ctxPos.set(null);
      rewindConfirmPos.set(null);
    }
  });

  return (
    <If
      when={props.selecting()}
      else={
        <View
          ref={props.rowRef}
          onLayout={props.onLayout}
          class={
            props.highlighted?.()
              ? `${props.class ?? "self-stretch"} rounded-2xl bg-sip-dot/[0.08]`
              : (props.class ?? "self-stretch")
          }
          onContextMenu={(e) => {
            ctxPos.set(e.pagePosition);
          }}
        >
          {props.children as any}
          <If when={Boolean(ctxPos())}>
            <Overlay
              anchor={ctxPos()}
              placement="bottom"
              align="start"
              margin={10}
              offset={2}
              onCancel={() => ctxPos.set(null)}
              onPressOutside={() => ctxPos.set(null)}
            >
              <SipPopoverCard testID="ai-message-context-menu" class="p-1.5 gap-0.5" style={{ width: 168 }}>
                <If when={Boolean(props.onContextEdit)}>
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() => {
                      ctxPos.set(null);
                      props.onContextEdit?.();
                    }}
                    class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                  >
                    <Ico icon={PenLine} size={12} class="text-muted-foreground" />
                    <Text class="text-[12px] text-foreground">编辑并重发</Text>
                  </View>
                </If>
                <If when={Boolean(props.onContextRewind)}>
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() => {
                      const pos = ctxPos();
                      ctxPos.set(null);
                      rewindConfirmPos.set(pos);
                    }}
                    class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                  >
                    <Ico icon={History} size={12} class="text-muted-foreground" />
                    <Text class="text-[12px] text-foreground">回溯到此轮…</Text>
                  </View>
                </If>
                <If when={Boolean(props.onContextSaveSingle)}>
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() => {
                      ctxPos.set(null);
                      props.onContextSaveSingle?.();
                    }}
                    class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                  >
                    <Ico icon={BookMarked} size={12} class="text-muted-foreground" />
                    <Text class="text-[12px] text-foreground">存为笔记</Text>
                  </View>
                </If>
                <View
                  role="button"
                  style={{ cursor: "pointer" }}
                  onPress={() => {
                    ctxPos.set(null);
                    props.onContextMultiSelect();
                  }}
                  class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                >
                  <Ico icon={Check} size={12} class={SIP_ACCENT.icon} />
                  <Text class="text-[12px] text-foreground">多选存笔记</Text>
                </View>
                <View class="my-1 border-t border-border" />
                <View
                  role="button"
                  style={{ cursor: "pointer" }}
                  onPress={() => {
                    ctxPos.set(null);
                    props.onContextCopy();
                  }}
                  class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                >
                  <Ico icon={Copy} size={12} class="text-muted-foreground" />
                  <Text class="text-[12px] text-foreground">复制内容</Text>
                </View>
              </SipPopoverCard>
            </Overlay>
          </If>
          <If when={Boolean(rewindConfirmPos())}>
            <Overlay
              anchor={rewindConfirmPos()}
              placement="bottom"
              align="start"
              margin={10}
              offset={2}
              onCancel={() => rewindConfirmPos.set(null)}
              onPressOutside={() => rewindConfirmPos.set(null)}
            >
              <SipPopoverCard testID="ai-rewind-confirm-popover" class="p-3 gap-2" style={{ width: 244 }}>
                <Text class="text-[12px] font-semibold text-foreground">回溯到此轮？</Text>
                <Text class="text-[11px] leading-[16px] text-muted-foreground">
                  {`将截断此轮之后的 ${props.rewindFollowingCount?.() ?? 0} 条消息，并把该问题填回输入框供你修改重发。`}
                </Text>
                <View class="flex-row items-center justify-end gap-1.5 pt-0.5">
                  <View
                    role="button"
                    focusable={false}
                    onPress={() => rewindConfirmPos.set(null)}
                    style={{ cursor: "pointer" }}
                    class="rounded-lg border border-border px-2.5 py-1 hover:bg-accent active:opacity-75"
                  >
                    <Text class="text-[11px] text-muted-foreground">取消</Text>
                  </View>
                  <View
                    testID="ai-rewind-confirm-btn"
                    role="button"
                    focusable={false}
                    onPress={() => {
                      rewindConfirmPos.set(null);
                      props.onContextRewind?.();
                    }}
                    style={{ cursor: "pointer" }}
                    class="rounded-lg bg-primary px-2.5 py-1 hover:opacity-90 active:opacity-75"
                  >
                    <Text class="text-[11px] font-medium text-primary-foreground">确认回溯</Text>
                  </View>
                </View>
              </SipPopoverCard>
            </Overlay>
          </If>
        </View>
      }
    >
      <View
        ref={props.rowRef}
        onLayout={props.onLayout}
        testID="ai-selectable-row"
        role="checkbox"
        accessibilityState={{ checked: props.selected() }}
        onPress={(e) => props.onToggle(Boolean(e.modifiers?.shift))}
        style={{ cursor: "pointer" }}
        class={
          props.selected()
            ? "self-stretch flex-row items-start gap-2 rounded-xl border border-primary/25 bg-primary/6 px-2 py-2"
            : "self-stretch flex-row items-start gap-2 rounded-xl border border-transparent hover:bg-accent/50 px-2 py-2"
        }
      >
        <View
          class="items-center justify-center shrink-0 pt-1"
          style={{ width: 22 }}
        >
          <View
            class="items-center justify-center rounded-full"
            style={{
              width: 18,
              height: 18,
              borderWidth: props.selected() ? 0 : 1.5,
              borderColor: "rgba(128,128,128,0.45)",
              backgroundColor: props.selected() ? SIP_ACCENT.mark : "transparent",
            }}
          >
            <If when={props.selected()}>
              <Ico icon={Check} size={11} class="text-white" />
            </If>
          </View>
        </View>
        <View class="flex-1 min-w-0">
          {props.children as any}
        </View>
      </View>
    </If>
  );
}

/**
 * In-place bottom bar replacing AiUnifiedComposer while multi-selecting AI chat messages.
 */
export function AiMultiSelectActionBar(props: {
  selectedCount: () => number;
  userCount: () => number;
  assistantCount: () => number;
  totalCount: () => number;
  savingMode: () => AiNoteSaveMode | null;
  onSelectAll: () => void;
  onSelectAnswersOnly: () => void;
  onMergeSave: () => void;
  onAiRefineSave: () => void;
  onSaveEach: () => void;
  onAppendDocNote?: () => void;
  onSharePoster?: () => void;
  onClose: () => void;
}) {
  const busy = () => props.savingMode() !== null;
  const disabled = () => busy() || props.selectedCount() === 0;
  const summary = () => {
    const n = props.selectedCount();
    if (n === 0) return "点选上方提问或回答，支持 Shift 连选";
    const u = props.userCount();
    const a = props.assistantCount();
    const parts: string[] = [];
    if (u > 0) parts.push(`${u} 问`);
    if (a > 0) parts.push(`${a} 答`);
    return parts.length > 0 ? `已选 ${n} 条（${parts.join(" · ")}）` : `已选 ${n} 条`;
  };

  return (
    <View testID="ai-multiselect-bar" class="px-3 pb-3 pt-2">
      <View class="rounded-2xl border border-border bg-card px-3 py-2.5 gap-2 shadow-sm">
        {/* Top info & quick filters */}
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-[11.5px] font-medium text-foreground line-clamp-1 flex-1 min-w-0">
            {summary()}
          </Text>
          <View class="flex-row items-center gap-1 shrink-0">
            <View
              role="button"
              onPress={() => { if (!busy()) props.onSelectAll(); }}
              style={{ cursor: busy() ? "default" : "pointer", opacity: busy() ? 0.5 : 1 }}
              class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
            >
              <Text class="text-[11px] text-muted-foreground">
                全选
              </Text>
            </View>
            <View
              role="button"
              onPress={() => { if (!busy()) props.onSelectAnswersOnly(); }}
              style={{ cursor: busy() ? "default" : "pointer", opacity: busy() ? 0.5 : 1 }}
              class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
            >
              <Text class="text-[11px] text-muted-foreground">
                仅选回答
              </Text>
            </View>
            <View
              role="button"
              accessibilityLabel="退出多选"
              onPress={() => { if (!busy()) props.onClose(); }}
              style={{ cursor: busy() ? "default" : "pointer", opacity: busy() ? 0.5 : 1 }}
              class="rounded-md p-1 hover:bg-accent active:opacity-75"
            >
              <Ico icon={X} size={13} class="text-muted-foreground" />
            </View>
          </View>
        </View>

        {/* Bottom save actions */}
        <View class="flex-row flex-wrap items-center gap-1.5">
          <View
            testID="ai-ms-merge-save"
            role="button"
            onPress={() => { if (!disabled()) props.onMergeSave(); }}
            style={{
              cursor: disabled() ? "default" : "pointer",
              opacity: disabled() && props.savingMode() !== "merge" ? 0.45 : 1,
            }}
            class="flex-row items-center gap-1.5 rounded-lg bg-primary px-2.5 py-1.5 active:opacity-80"
          >
            <If
              when={props.savingMode() === "merge"}
              else={<Ico icon={BookMarked} size={12} class="text-primary-foreground" />}
            >
              <SipSpinner size={11} color="#FFFFFF" trackColor="rgba(255,255,255,0.28)" />
            </If>
            <Text class="text-[11.5px] font-medium text-primary-foreground">
              {props.savingMode() === "merge" ? "保存中…" : "合并存为 1 篇"}
            </Text>
          </View>

          <View
            testID="ai-ms-refine-save"
            role="button"
            onPress={() => { if (!disabled()) props.onAiRefineSave(); }}
            style={{
              cursor: disabled() ? "default" : "pointer",
              opacity: disabled() && props.savingMode() !== "refine" ? 0.45 : 1,
            }}
            class="flex-row items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/8 px-2.5 py-1.5 hover:bg-primary/14 active:opacity-80"
          >
            <If
              when={props.savingMode() === "refine"}
              else={<Ico icon={Feather} size={12} class={SIP_ACCENT.icon} />}
            >
              <SipSpinner size={11} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.2)" />
            </If>
            <Text class="text-[11.5px] font-medium text-foreground">
              {props.savingMode() === "refine" ? "提炼中…" : "AI 提炼成篇"}
            </Text>
          </View>

          <View
            testID="ai-ms-each-save"
            role="button"
            onPress={() => { if (!disabled()) props.onSaveEach(); }}
            style={{
              cursor: disabled() ? "default" : "pointer",
              opacity: disabled() && props.savingMode() !== "each" ? 0.45 : 1,
            }}
            class="flex-row items-center gap-1.5 rounded-lg border border-border bg-secondary/70 px-2.5 py-1.5 hover:bg-accent active:opacity-80"
          >
            <If
              when={props.savingMode() === "each"}
              else={<Ico icon={FileText} size={12} class="text-muted-foreground" />}
            >
              <SipSpinner size={11} color={SIP_ACCENT.mark} />
            </If>
            <Text class="text-[11.5px] text-foreground">
              {props.savingMode() === "each" ? "保存中…" : "逐条保存"}
            </Text>
          </View>

          <If when={Boolean(props.onAppendDocNote)}>
            <View
              testID="ai-ms-append-save"
              role="button"
              onPress={() => { if (!disabled()) props.onAppendDocNote?.(); }}
              style={{
                cursor: disabled() ? "default" : "pointer",
                opacity: disabled() && props.savingMode() !== "append" ? 0.45 : 1,
              }}
              class="flex-row items-center gap-1.5 rounded-lg border border-border bg-secondary/70 px-2.5 py-1.5 hover:bg-accent active:opacity-80"
            >
              <If
                when={props.savingMode() === "append"}
                else={<Ico icon={PenLine} size={12} class="text-muted-foreground" />}
              >
                <SipSpinner size={11} color={SIP_ACCENT.mark} />
              </If>
              <Text class="text-[11.5px] text-foreground">
                {props.savingMode() === "append" ? "追加中…" : "追加到本篇"}
              </Text>
            </View>
          </If>
          <If when={Boolean(props.onSharePoster)}>
            <View
              testID="ai-ms-share-poster"
              role="button"
              onPress={() => { if (!disabled()) props.onSharePoster?.(); }}
              style={{
                cursor: disabled() ? "default" : "pointer",
                opacity: disabled() ? 0.45 : 1,
              }}
              class="flex-row items-center gap-1.5 rounded-lg border border-border bg-secondary/70 px-2.5 py-1.5 hover:bg-accent active:opacity-80"
            >
              <Ico icon={ImageIcon} size={12} class={SIP_ACCENT.icon} />
              <Text class="text-[11.5px] text-foreground">
                生成问答长图
              </Text>
            </View>
          </If>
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
  voiceTarget: () => string;
  value: () => string;
  onChange: (val: string) => void;
  onSubmit: () => void;
  onStop?: () => void;
  onQueueSubmit?: () => void;
  onSteerSubmit?: () => void;
  placeholder: () => string;
  busy: () => boolean;
  mode: () => AiComposerMode;
  onModeChange: (m: AiComposerMode) => void;
  ratio: () => ImageAspectRatio;
  onRatioChange: (r: ImageAspectRatio) => void;
  imageStyle?: () => InfographicStyleId;
  onImageStyleChange?: (s: InfographicStyleId) => void;
  scope?: QuickPromptScope;
  quickPrompts?: () => readonly ComposerQuickPrompt[];
  onPickPrompt?: (prompt: string) => void;
  hasTurns?: () => boolean;
  onClear?: () => void;
  onExportPdf?: () => void;
  exportingPdf?: () => boolean;
  onEnterMultiSelect?: () => void;
  onOpenFind?: () => void;
  onToggleVideoConfig?: () => void;
  videoConfigOpen?: () => boolean;
  supportsImageGen?: boolean;
  imageChoice?: { label: () => string; disabled: () => boolean; toggle: () => void };
  attachedQuote?: () => string | null;
  onClearQuote?: () => void;
  pastedBlocks?: () => readonly PastedTextBlock[];
  onAddPastedBlock?: (block: PastedTextBlock) => void;
  onRemovePastedBlock?: (id: string) => void;
  promptHistory?: () => readonly string[];
  contextUsage?: () => ChatContextUsage | null;
  onFocusedChange?: (focused: boolean) => void;
  onUserTyping?: () => void;
  prediction?: { text: () => string; dismiss: () => void };
  inputRef?: (r: InputRef | null) => void;
}) {
  const plusAnchor = popupAnchor();
  const plusOpen = signal(false);
  const slashDismissedVal = signal<string | null>(null);
  const slashSelectedIdx = signal(0);
  const inputHeight = signal(28);
  const compactModel = signal(false);
  const steerModHeld = signal(false);
  const previewPasteId = signal<string | null>(null);
  const pastePreviewAnchor = popupAnchor();
  const promptNav = createPromptHistoryNav();
  let localInputRef: InputRef | null = null;
  let lastEsc = escapeDismissTick();
  let lastEscStopAt = 0;
  const voice = createVoiceInput({
    target: props.voiceTarget,
    value: props.value,
    input: () => localInputRef,
    beforeStart: () => {
      plusOpen.set(false);
      slashDismissedVal.set(props.value());
      steerModHeld.set(false);
      promptNav.reset();
      lastEscStopAt = 0;
    },
  });
  const { focused, composing } = voice;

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
      hideDrawModes: props.supportsImageGen === false,
      hasTurns: Boolean(props.hasTurns?.() && props.onEnterMultiSelect),
    });
  });
  const slashMenuOpen = computed(
    () =>
      !voice.active() && !props.busy() &&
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
    if (item.kind === "action") {
      props.onChange("");
      if (item.action === "multi_select_notes") {
        props.onEnterMultiSelect?.();
      } else if (item.action === "find_in_chat") {
        props.onOpenFind?.();
      }
      return;
    }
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

  // -- 只有空白的普通问答框接受整句。占位文字不会启用发送按钮。 --
  const suggestion = computed(() => {
    if (voice.active() || !props.prediction || props.value() || props.busy() || props.mode() !== "ask"
      || composing() || plusOpen() || openPopupCount() || slashMenuOpen()
      || props.attachedQuote?.() || props.pastedBlocks?.().length) return "";
    return props.prediction.text();
  });

  function acceptSuggestion() {
    const text = suggestion();
    if (!text || !localInputRef) return;
    props.prediction?.dismiss();
    localInputRef.focus();
    localInputRef.insertText(text);
  }

  effect(() => {
    if (!focused() || !suggestion()) return;
    return keymap.bind({
      tab: () => { if (focused()) acceptSuggestion(); },
      escape: () => { if (focused() && suggestion()) props.prediction?.dismiss(); },
    }, { when: "always", forFocus: true });
  });

  const supportsImg = () => props.supportsImageGen !== false;
  const liveImageIntent = computed(() =>
    supportsImg() ? detectImageIntent(props.value()) : { mode: "none" as const }
  );
  const liveRatioHint = computed(() => extractImageRatioFromText(props.value()));
  const showImageBar = computed(
    () => supportsImg() && props.mode() === "draw"
  );
  const showImageOptIn = computed(
    () =>
      supportsImg() &&
      props.mode() === "ask" &&
      (props.imageChoice ? Boolean(props.imageChoice.label()) : liveImageIntent().mode !== "none")
  );
  const effectiveDisplayRatio = computed<ImageAspectRatio>(
    () => liveRatioHint().ratio ?? props.ratio()
  );
  const hasText = computed(() => props.value().trim().length > 0);
  const hasPasted = computed(() => (props.pastedBlocks?.().length ?? 0) > 0);
  const hasPayload = computed(() => hasText() || hasPasted());
  const canSend = computed(() => !props.busy() && hasPayload());
  const canQueue = computed(() => props.busy() && Boolean(props.onQueueSubmit) && hasPayload());
  const activePasteBlock = computed(() => {
    const id = previewPasteId();
    if (!id) return null;
    return props.pastedBlocks?.().find((b) => b.id === id) ?? null;
  });

  effect(() => {
    if (!props.value()) {
      inputHeight.set(28);
    }
  });

  return (
    <View class="px-3 pb-3 pt-2 gap-1.5">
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
                const showActionHeader = () =>
                  idx() === 0 && item().kind === "action";
                const showModeHeader = () => {
                  if (item().kind !== "mode") return false;
                  if (idx() === 0) return true;
                  return slashItems()[idx() - 1]?.kind === "action";
                };
                const showPromptHeader = () => {
                  if (item().kind !== "prompt") return false;
                  if (idx() === 0) return true;
                  const prev = slashItems()[idx() - 1];
                  return prev?.kind === "mode" || prev?.kind === "action";
                };
                return (
                  <View class="gap-0.5">
                    <If when={showActionHeader()}>
                      <Text class="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold text-muted-foreground">
                        对话操作
                      </Text>
                    </If>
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
                              item().kind === "action"
                                ? BookMarked
                                : item().kind === "mode"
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
        {/* 助理可按本条指令直接绘图。伴读保留手动勾选。 */}
        <If when={showImageOptIn()}>
          <View class="flex-row items-center justify-between gap-2 pb-1">
            <View
              testID="ai-composer-opt-in-draw"
              role="checkbox"
              accessibilityState={{ checked: Boolean(props.imageChoice && !props.imageChoice.disabled()) }}
              onPress={() => props.imageChoice ? props.imageChoice.toggle() : props.onModeChange("draw")}
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-1.5 rounded-full bg-secondary/70 border border-border px-2.5 py-0.5 hover:bg-accent active:opacity-75"
            >
              <View class="w-3.5 h-3.5 rounded-[4px] border border-muted-foreground/70 bg-card items-center justify-center">
                <If when={Boolean(props.imageChoice && !props.imageChoice.disabled())}>
                  <Ico icon={Check} size={11} class="text-foreground" />
                </If>
              </View>
              <Ico icon={ImageIcon} size={11} class="text-muted-foreground" />
              <Text class="text-[11px] font-medium text-foreground">
                {props.imageChoice?.label() || "本条使用 AI 生图"}
              </Text>
            </View>
            <Text class="text-[10.5px] text-muted-foreground">
              {props.imageChoice ? t("assistant.textInstead") : "不勾选则按文字 / 矢量图解回答"}
            </Text>
          </View>
        </If>

        {/* Inline Active Draw Mode Bar (explicit opt-in only) */}
        <If when={showImageBar()}>
          <View class="gap-1.5 pb-1">
            <View class="flex-row items-center justify-between gap-1.5 flex-wrap">
              <View class="flex-row items-center gap-1.5 rounded-full bg-secondary border border-border px-2.5 py-0.5">
                <Ico icon={ImageIcon} size={11} class={SIP_ACCENT.icon} />
                <Text class="text-[11px] font-medium text-foreground">
                  {liveRatioHint().matchedLabel
                    ? `画图模式 · ${liveRatioHint().matchedLabel}`
                    : "画图模式"}
                </Text>
                <View
                  onPress={() => props.onModeChange("ask")}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="rounded-full p-0.5 hover:bg-accent"
                >
                  <Ico icon={X} size={10} class="text-muted-foreground" />
                </View>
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
                <Each of={[...INFOGRAPHIC_STYLE_PRESETS]}>
                  {(st) => {
                    const active = () => props.imageStyle?.() === st().id;
                    return (
                      <View
                        onPress={() => props.onImageStyleChange?.(st().id)}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class={
                          active()
                            ? "flex-row items-center gap-1 rounded-md border border-primary/50 bg-primary/10 px-1.5 py-0.5 active:opacity-75"
                            : "flex-row items-center gap-1 rounded-md border border-border/60 bg-secondary/30 hover:bg-secondary/70 px-1.5 py-0.5 active:opacity-75"
                        }
                      >
                        <SipTooltip label={() => `${st().reference} · ${st().desc}`} />
                        <View class="flex-row items-center gap-0.5" style={{ flexShrink: 0 }}>
                          <View
                            style={{
                              width: 5,
                              height: 5,
                              borderRadius: 2.5,
                              backgroundColor: st().swatches[0],
                              borderWidth: 0.5,
                              borderColor: "rgba(128,128,128,0.35)",
                            }}
                          />
                          <View
                            style={{
                              width: 5,
                              height: 5,
                              borderRadius: 2.5,
                              backgroundColor: st().swatches[2],
                            }}
                          />
                        </View>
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

        {/* Attached Quote Chip (soft rounded card, zero left bar) */}
        <If when={Boolean(props.attachedQuote?.())}>
          <View
            testID="ai-composer-quote-chip"
            class="flex-row items-start justify-between gap-2 rounded-xl border border-border/80 bg-secondary/75 px-2.5 py-1.5"
          >
            <View class="flex-row items-start gap-1.5 flex-1 min-w-0">
              <Ico icon={Quote} size={11} class={`${SIP_ACCENT.icon} shrink-0 mt-0.5`} />
              <Text class="text-[11px] leading-[16px] text-muted-foreground line-clamp-2 flex-1 min-w-0">
                {clampQuotePreview(props.attachedQuote?.() ?? "", 160)}
              </Text>
            </View>
            <View
              role="button"
              focusable={false}
              accessibilityLabel="移除引用"
              onPress={() => props.onClearQuote?.()}
              style={{ cursor: "pointer" }}
              class="h-5 w-5 rounded-md items-center justify-center hover:bg-accent active:opacity-75 shrink-0"
            >
              <Ico icon={X} size={11} class="text-muted-foreground" />
            </View>
          </View>
        </If>

        {/* Folded Long Pasted Text Chips (Orca-style, soft rounded pills, zero left bar) */}
        <If when={hasPasted()}>
          <View class="flex-row flex-wrap items-center gap-1.5">
            <Each of={[...(props.pastedBlocks?.() ?? [])]}>
              {(blk) => (
                <View class="relative">
                  <View
                    ref={pastePreviewAnchor.ref}
                    testID="ai-composer-paste-chip"
                    class="flex-row items-center gap-1.5 rounded-lg border border-border/80 bg-secondary/75 px-2 py-1"
                  >
                    <View
                      role="button"
                      focusable={false}
                      onPress={() => previewPasteId.set(previewPasteId() === blk().id ? null : blk().id)}
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-1.5 active:opacity-75"
                    >
                      <Ico icon={FileText} size={11} class="text-muted-foreground" />
                      <Text class="text-[10.5px] font-medium text-foreground">
                        {`已粘贴文本 · ${blk().charCount} 字 · ${blk().lineCount} 行`}
                      </Text>
                    </View>
                    <View
                      role="button"
                      focusable={false}
                      accessibilityLabel="移除粘贴文本"
                      onPress={() => {
                        if (previewPasteId() === blk().id) previewPasteId.set(null);
                        props.onRemovePastedBlock?.(blk().id);
                      }}
                      style={{ cursor: "pointer" }}
                      class="h-4 w-4 rounded items-center justify-center hover:bg-accent active:opacity-75"
                    >
                      <Ico icon={X} size={10} class="text-muted-foreground" />
                    </View>
                  </View>
                </View>
              )}
            </Each>
            <If when={activePasteBlock()}>
              {(blk) => (
                <Popup anchor={pastePreviewAnchor} close={() => previewPasteId.set(null)} above>
                  <SipPopoverCard class="p-2.5 gap-1.5" style={{ width: 290, maxHeight: 220 }}>
                    <Text class="text-[10.5px] font-semibold text-muted-foreground">
                      {`粘贴内容预览（${blk().charCount} 字 · ${blk().lineCount} 行）`}
                    </Text>
                    <Scroll style={{ maxHeight: 170 }}>
                      <Text class="text-[11px] leading-[16px] text-foreground">
                        {blk().text}
                      </Text>
                    </Scroll>
                  </SipPopoverCard>
                </Popup>
              )}
            </If>
          </View>
        </If>

        {/* Borderless Auto-Growing Multiline Input Field (Enter sends, Shift+Enter newline) */}
        <View class="px-0.5 py-0.5 flex-row items-start gap-2">
          <Input
            testID="ai-composer-input"
            onSelectionChange={voice.onSelection}
            ref={(r) => {
              localInputRef = r;
              props.inputRef?.(r);
            }}
            value={props.value()}
            multiline
            submitBehavior="submit"
            pasteBehavior="report"
            placeholder={
              voice.active() ? "" : props.busy() && props.onQueueSubmit
                ? "正在回复… 输入可排队，⌘Enter 立即改问"
                : props.mode() === "draw"
                  ? "描述想生成的图解、概念图或配图…"
                  : props.mode() === "video"
                    ? "输入讲解主题，回车生成视频…"
                    : suggestion() || props.placeholder()
            }
            onFocus={() => {
              focused.set(true);
              warmDesktopAi();
              props.onFocusedChange?.(true);
            }}
            onCompositionChange={e => {
              composing.set(e.composing);
              if (e.composing) props.prediction?.dismiss();
            }}
            onBlur={() => {
              focused.set(false);
              composing.set(false);
              steerModHeld.set(false);
              props.onFocusedChange?.(false);
            }}
            onPaste={(e) => {
              const raw = e.text ?? "";
              if (!raw) return;
              const { text: clean, removedCount } = stripHiddenPromptCharacters(raw);
              if (removedCount > 0) {
                notify(`已清理粘贴文本中的 ${removedCount} 个隐形字符`);
              }
              if (!clean) return;
              if (props.onAddPastedBlock && shouldFoldPastedText(clean)) {
                props.onAddPastedBlock(createPastedTextBlock(clean));
              } else {
                localInputRef?.insertText(clean);
              }
            }}
            onKeyDown={(e) => {
              if (voice.active()) return;
              if (e.key === "Meta" || e.key === "Control") {
                steerModHeld.set(true);
              }
              if (
                e.key === "Escape" &&
                props.busy() &&
                Boolean(props.onStop) &&
                !slashMenuOpen() &&
                !plusOpen()
              ) {
                const now = Date.now();
                if (now - lastEscStopAt <= 1200) {
                  lastEscStopAt = 0;
                  props.onStop?.();
                } else {
                  lastEscStopAt = now;
                  notify("再按一次 Esc 停止生成");
                }
                return;
              }
              if (
                e.key === "Enter" &&
                (e.modifiers.platform || e.modifiers.control) &&
                props.busy() &&
                hasPayload() &&
                props.onSteerSubmit
              ) {
                promptNav.reset();
                props.onSteerSubmit();
                return;
              }
              if (!slashMenuOpen() && props.promptHistory) {
                const hist = props.promptHistory();
                if (e.key === "ArrowUp" && !e.modifiers.platform && !e.modifiers.control && !e.modifiers.alt && !e.modifiers.shift) {
                  const recalled = promptNav.stepUp(props.value(), hist);
                  if (recalled !== null) {
                    props.onChange(recalled);
                  }
                } else if (e.key === "ArrowDown" && promptNav.isBrowsing()) {
                  const nextVal = promptNav.stepDown(hist);
                  if (nextVal !== null) {
                    props.onChange(nextVal);
                  }
                }
              }
            }}
            onKeyUp={(e) => {
              if (e.key === "Meta" || e.key === "Control") {
                steerModHeld.set(false);
              }
            }}
            onChange={(e) => {
              voice.onEdit();
              slashDismissedVal.set(null);
              if (e.value !== props.value()) {
                props.prediction?.dismiss();
                markComposerTyping();
                props.onUserTyping?.();
              }
              props.onChange(e.value);
            }}
            onContentSizeChange={(e) => {
              const nextH = Math.max(28, Math.min(132, Math.ceil(e.size.height) + 6));
              if (nextH !== inputHeight()) inputHeight.set(nextH);
            }}
            onSubmit={() => {
              if (voice.onSubmit()) return;
              if (slashMenuOpen()) {
                const items = slashItems();
                const picked = items[Math.min(slashSelectedIdx(), items.length - 1)];
                if (picked) {
                  applySlashItem(picked, "execute");
                  return;
                }
              }
              promptNav.reset();
              if (canQueue()) {
                props.onQueueSubmit?.();
                return;
              }
              if (canSend()) props.onSubmit();
            }}
            style={{ minHeight: 28, height: suggestion() ? undefined : inputHeight() }}
            class="flex-1 min-w-0 text-[13px] text-foreground"
          />
          <If when={Boolean(suggestion())}>
            <View testID="ai-composer-tab" focusable={false} role="button"
              accessibilityLabel={t("assistant.acceptPrediction", { text: suggestion() })}
              tooltip={<SipTooltip label={() => t("assistant.acceptPrediction", { text: suggestion() })} />}
              onPress={acceptSuggestion} style={{ cursor: "pointer", flexShrink: 0 }}
              class="mt-0.5 h-5 justify-center px-1.5 rounded-md border border-border hover:bg-accent active:opacity-75">
              <Text class="text-[11px] font-medium text-muted-foreground">Tab</Text>
            </View>
          </If>
        </View>

        {/* Integrated Bottom Toolbar Inside the Same Card */}
        <View class="flex-row items-center justify-between gap-2 pt-0.5">
          <If when={!voice.active()} else={<VoiceStatus voice={voice} id="ai-voice" />}>
          <View class="flex-row items-center gap-1 flex-1 min-w-0"
            onLayout={e => compactModel.set(e.bounds.size.width < 218)}>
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
                      <If when={supportsImg()}>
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
                      </If>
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

                      <If when={Boolean(props.hasTurns?.()) && (Boolean(props.onOpenFind) || Boolean(props.onEnterMultiSelect) || Boolean(props.onExportPdf) || Boolean(props.onClear))}>
                        <View class="my-1 border-t border-border" />
                        <If when={Boolean(props.onOpenFind)}>
                          <View
                            onPress={() => {
                              plusOpen.set(false);
                              props.onOpenFind?.();
                            }}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                          >
                            <Ico icon={Search} size={13} class="text-muted-foreground" />
                            <Text class="text-[12px] text-foreground">搜索对话内容（⌘⇧F）</Text>
                          </View>
                        </If>
                        <If when={Boolean(props.onEnterMultiSelect)}>
                          <View
                            onPress={() => {
                              plusOpen.set(false);
                              props.onEnterMultiSelect?.();
                            }}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                          >
                            <Ico icon={BookMarked} size={13} class={SIP_ACCENT.icon} />
                            <Text class="text-[12px] text-foreground">多选对话存为笔记</Text>
                          </View>
                        </If>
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
            <ChatModelPicker compact={compactModel} />

            {/* Orca-Style Context Usage Ring */}
            <AiContextUsageRing usage={props.contextUsage} onClearChat={props.onClear} />
          </View>
          </If>
          {/* Circular Send / Queue / Steer + Stop Controls */}
          <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
            <VoiceButton voice={voice} id="ai-voice" />
            <If when={!voice.active()} else={<CancelVoice voice={voice} id="ai-voice" />}>
            <If when={canQueue()}>
              <View
                testID={steerModHeld() && props.onSteerSubmit ? "ai-composer-steer-send" : "ai-composer-queue-send"}
                role="button"
                focusable={false}
                accessibilityLabel={steerModHeld() && props.onSteerSubmit ? "立即打断并改问" : "加入待发送队列"}
                tooltip={
                  <SipTooltip
                    label={steerModHeld() && props.onSteerSubmit ? "立即打断并改问（⌘Enter）" : "加入待发送队列（Enter · ⌘Enter 打断改问）"}
                  />
                }
                onPress={() => {
                  promptNav.reset();
                  if (steerModHeld() && props.onSteerSubmit) {
                    props.onSteerSubmit();
                  } else {
                    props.onQueueSubmit?.();
                  }
                }}
                style={{ cursor: "pointer", ...sipButtonTransition() }}
                class={
                  steerModHeld() && props.onSteerSubmit
                    ? "w-7 h-7 rounded-full bg-primary items-center justify-center active:opacity-75"
                    : "w-7 h-7 rounded-full border border-border bg-secondary hover:bg-accent items-center justify-center active:opacity-75"
                }
              >
                <Ico
                  icon={steerModHeld() && props.onSteerSubmit ? Zap : Send}
                  size={12}
                  class={steerModHeld() && props.onSteerSubmit ? "text-primary-foreground" : "text-foreground"}
                />
              </View>
            </If>
            <If
              when={props.busy() && Boolean(props.onStop)}
              else={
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
              }
            >
              <View
                testID="ai-composer-stop"
                role="button"
                focusable={false}
                accessibilityLabel="停止生成"
                tooltip={<SipTooltip label="停止生成（保留当前内容）" />}
                onPress={() => props.onStop?.()}
                style={{ cursor: "pointer", ...sipButtonTransition() }}
                class="w-7 h-7 rounded-full bg-foreground hover:opacity-90 items-center justify-center active:opacity-75"
              >
                <Ico icon={Square} size={10} class="text-background" />
              </View>
            </If>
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
