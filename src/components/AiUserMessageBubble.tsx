/**
 * [INPUT]: AssistantExcerpt 在助理引文内展开长划线。收起时通知会话定位当前问题。depends on nsh primitives (cleanup, Clipboard, signal, Text, View), Lucide icons from ./Icons, SipTooltip, i18n t, notify, starter prompt registries from ./AiChatEmptyIntro, and DEFAULT_QUICK_PROMPTS / readQuickPrompts from ../utils/quickPrompts
 * [OUTPUT]: 学习助理完整展示短引文。长划线折叠时仍可查看末尾。其他引用默认保留两行。用户提问正文与引文支持拖选复制，气泡下方预留固定高度 hover 操作栏（复制、填回输入框、重新发送，零布局抖动）。exports summarizeBuiltInPrompt (maps any built-in or saved quick prompt to a crisp short title + semantic icon) and AiUserMessageBubble (soft neutral, collapsible narrow-sidebar user message bubble with optional fontFamily sync)
 * [POS]: Shared user-turn bubble reused by AssistantConversation, MediaCompanionPanel, ArticleReader, and BookReaderInspector to replace heavy dark bubbles and hide verbose internal prompt templates
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, Clipboard, signal, Text, View } from "nsh";
import { notify } from "../store/appStore";
import { t } from "../utils/i18n";
import { createStudyExcerpt, StudyExcerptToggle } from "./AssistantExcerpt";
import { SipTooltip } from "./SipTooltip";
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Code2,
  Compass,
  Copy,
  Feather,
  GitBranch,
  GraduationCap,
  Ico,
  ImageIcon,
  Layers,
  MessageSquare,
  PenLine,
  Quote,
  RotateCcw,
  Search,
} from "./Icons";
import { ARTICLE_PROMPTS, BOOK_PROMPTS, MEDIA_PROMPTS } from "./AiChatEmptyIntro";
import { DEFAULT_QUICK_PROMPTS, readQuickPrompts } from "../utils/quickPrompts";

export interface BuiltInPromptSummary {
  label: string;
  icon: string;
}

function normalizePromptText(raw: string): string {
  return (raw || "").replace(/\s+/g, " ").trim();
}

/** Legacy starter prompts kept so existing SQLite Q&A history also displays clean short titles. */
const LEGACY_PROMPT_PREFIXES: ReadonlyArray<{ prefix: string; label: string; icon: string }> = [
  { prefix: "请帮我批判性地审视这篇文章", label: "拆解底层逻辑与局限", icon: Layers },
  { prefix: "读完这篇文章，对我日常的工作", label: "给我的行动启发", icon: Compass },
  { prefix: "请把这篇文章中提到的关键案例", label: "梳理关键案例与数据", icon: Search },
  { prefix: "请从这篇文章里挑出 5 句", label: "摘录最值得分享的金句", icon: Quote },
  { prefix: "请把这期节目里提到的具体案例", label: "梳理关键案例与数据", icon: Layers },
  { prefix: "听完这期节目，有哪些反常识", label: "听完最值得带走的启发", icon: Compass },
  { prefix: "请按时间顺序梳理这期节目", label: "按话题梳理时间线", icon: Search },
];

function pickQuickPromptIcon(id: string, body: string): string {
  if (id.includes("quiz")) return GraduationCap;
  if (id.includes("diagram") || body.startsWith("/画图")) return ImageIcon;
  if (id.includes("infographic")) return Code2;
  if (id.includes("feynman")) return MessageSquare;
  if (id.includes("redteam") || id.includes("assumptions")) return Layers;
  if (id.includes("action")) return Compass;
  if (id.includes("quote")) return Quote;
  if (id.includes("outline")) return BookOpen;
  return Feather;
}

/**
 * Recognizes Sip's built-in and saved quick prompts (including historical turns persisted in SQLite)
 * so narrow Q&A sidebars display a crisp short title with an optional prompt disclosure toggle.
 */
export function summarizeBuiltInPrompt(raw: string): BuiltInPromptSummary | null {
  const text = (raw || "").trim();
  if (!text) return null;

  // 1. Structural / multimodal built-in prompts (works across wording tweaks)
  if (
    text.includes("```artifact") &&
    (text.includes("交互式信息图解") || text.includes("var(--sip-paper)"))
  ) {
    return { label: "生成交互图解", icon: Code2 };
  }
  if (text.includes("```mindmap") && text.includes("思维导图")) {
    return { label: "生成思维导图", icon: GitBranch };
  }
  if (text.includes("```infographic") && text.includes("信息图")) {
    return { label: "生成矢量信息图", icon: Code2 };
  }
  if (text.startsWith("请直接基于") && text.includes("知识讲解短视频")) {
    return { label: "生成讲解视频", icon: Clapperboard };
  }

  const norm = normalizePromptText(text);

  // 2. Exact match against all starter prompts (Article / Media / Book)
  for (const list of [ARTICLE_PROMPTS, MEDIA_PROMPTS, BOOK_PROMPTS]) {
    for (const item of list) {
      if (item.action === "video") continue;
      if (normalizePromptText(item.prompt) === norm) {
        return { label: item.title, icon: item.icon };
      }
    }
  }

  // 3. Exact match against built-in + user-saved Quick Prompts (only collapse when body is notably longer than title)
  for (const item of DEFAULT_QUICK_PROMPTS) {
    if (normalizePromptText(item.body) === norm) {
      return { label: item.title, icon: pickQuickPromptIcon(item.id, item.body) };
    }
  }
  for (const item of readQuickPrompts()) {
    const bodyNorm = normalizePromptText(item.body);
    if (bodyNorm && bodyNorm === norm && bodyNorm.length > item.title.length + 12) {
      return { label: item.title, icon: pickQuickPromptIcon(item.id, item.body) };
    }
  }

  // 4. Legacy starter prompts persisted from earlier versions
  for (const legacy of LEGACY_PROMPT_PREFIXES) {
    if (norm.startsWith(legacy.prefix)) {
      return { label: legacy.label, icon: legacy.icon };
    }
  }

  return null;
}

/** Counts approximate visual lines / length to decide whether an ordinary user prompt should auto-collapse. */
function isLongUserPrompt(raw: string): boolean {
  const trimmed = (raw || "").trim();
  if (trimmed.length > 140) return true;
  const lineCount = trimmed.split("\n").length;
  return lineCount > 4;
}

export function AiUserMessageBubble(props: {
  content: () => string;
  jumped?: () => boolean;
  highlighted?: () => boolean;
  sourceQuote?: () => string | null | undefined;
  fullSourceQuote?: boolean;
  onSourceFold?: () => void;
  onSourceToggle?: () => void;
  canJumpSource?: () => boolean;
  onJumpSource?: () => void;
  onReuse?: (content: string) => void;
  onRetry?: (content: string) => void;
  retryDisabled?: () => boolean;
  fontSize?: () => number;
  lineHeight?: () => number;
  fontFamily?: () => string;
}) {
  const expanded = signal(false);
  const hovered = signal(false);
  const copied = signal(false);
  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (copyTimer) {
      clearTimeout(copyTimer);
      copyTimer = null;
    }
  });

  async function copyPrompt() {
    const text = props.content();
    if (!text) return;
    try {
      const status = await Clipboard.write({ text });
      if (status === "failed") throw new Error("copy failed");
      copied.set(true);
      notify(t("common.copied"));
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copyTimer = null;
        copied.set(false);
      }, 1800);
    } catch {
      notify(t("common.copyFailed"), "error");
    }
  }

  const preset = () => summarizeBuiltInPrompt(props.content());
  const longText = () => !preset() && isLongUserPrompt(props.content());
  const hasQuote = () => Boolean(props.sourceQuote?.());
  const excerpt = createStudyExcerpt(() => props.fullSourceQuote ? props.sourceQuote?.() || "" : "");
  const isLit = () => Boolean(props.jumped?.() || props.highlighted?.());
  const fontSize = () => props.fontSize?.() ?? 13;
  const lineHeight = () => props.lineHeight?.() ?? Math.round(fontSize() * 1.54);
  const textStyle = () => {
    const ff = props.fontFamily?.();
    return ff
      ? { fontSize: fontSize(), lineHeight: lineHeight(), fontFamily: ff }
      : { fontSize: fontSize(), lineHeight: lineHeight() };
  };

  return (
    <View
      class={hasQuote() ? "self-stretch gap-1" : "self-end items-end max-w-[90%] gap-1"}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
    >
      <View
        testID="ai-user-bubble"
        class={
          isLit()
            ? hasQuote()
              ? "self-stretch rounded-2xl bg-sip-dot/[0.08] border border-sip-dot/28 px-3.5 py-2.5 gap-1.5"
              : "rounded-2xl bg-sip-dot/[0.08] border border-sip-dot/28 px-3.5 py-2.5 gap-1.5"
            : hasQuote()
              ? "self-stretch rounded-2xl bg-secondary border border-border/70 px-3.5 py-2.5 gap-1.5"
              : "rounded-2xl bg-secondary border border-border/70 px-3.5 py-2.5 gap-1.5"
        }
      >
        <If when={hasQuote()}>
          <View class="rounded-lg bg-background/80 border border-border/70 px-2.5 py-2 gap-1">
            <StudyExcerptToggle excerpt={excerpt} testID="assistant-quote-expand" onFold={props.onSourceFold} onToggle={props.onSourceToggle} />
            <View selectable>
              <Text testID="ai-user-source-quote" style={props.fullSourceQuote ? textStyle() : undefined} class={props.fullSourceQuote
                ? excerpt.collapsed() ? "line-clamp-4 text-[13px] leading-[20px] text-foreground/85"
                  : "text-[13px] leading-[20px] text-foreground/85"
                : "line-clamp-2 text-[11.5px] leading-[17px] text-muted-foreground"}>
                “{props.sourceQuote?.()}”
              </Text>
            </View>
            <If when={Boolean(props.canJumpSource?.() && props.onJumpSource)}>
              <View
                onPress={() => props.onJumpSource?.()}
                role="button"
                style={{ cursor: "pointer" }}
                class="self-start active:opacity-75"
              >
                <Text class="text-[11px] font-medium text-sip-accent">↩ 查看原文</Text>
              </View>
            </If>
          </View>
        </If>

        <If
          when={preset()}
          else={
            <View class="gap-1.5">
              <View selectable>
                <Text
                  class={
                    longText() && !expanded()
                      ? "text-foreground line-clamp-4"
                      : "text-foreground"
                  }
                  style={textStyle()}
                >
                  {props.content()}
                </Text>
              </View>
              <If when={longText()}>
                <View
                  role="button"
                  onPress={() => expanded.set(!expanded())}
                  style={{ cursor: "pointer" }}
                  class="self-start flex-row items-center gap-1 rounded-md px-1.5 py-0.5 -ml-1 hover:bg-accent active:opacity-75"
                >
                  <Ico
                    icon={expanded() ? ChevronUp : ChevronDown}
                    size={12}
                    class="text-muted-foreground"
                  />
                  <Text class="text-[11px] font-medium text-muted-foreground">
                    {expanded() ? "收起" : "展开全部"}
                  </Text>
                </View>
              </If>
            </View>
          }
        >
          {(info) => (
            <View class="gap-1.5">
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                  <Ico
                    icon={info().icon}
                    size={13}
                    class="text-sip-accent shrink-0"
                  />
                  <Text class="text-[13px] font-medium leading-[19px] text-foreground line-clamp-1">
                    {info().label}
                  </Text>
                </View>
                <View
                  role="button"
                  onPress={() => expanded.set(!expanded())}
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-0.5 rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75 shrink-0"
                >
                  <Text class="text-[10.5px] text-muted-foreground">
                    {expanded() ? "收起" : "提示词"}
                  </Text>
                  <Ico
                    icon={expanded() ? ChevronUp : ChevronDown}
                    size={11}
                    class="text-muted-foreground"
                  />
                </View>
              </View>
              <If when={expanded()}>
                <View selectable class="rounded-lg bg-background/70 border border-border/60 px-2.5 py-2">
                  <Text class="text-[11.5px] leading-[17px] text-muted-foreground">
                    {props.content()}
                  </Text>
                </View>
              </If>
            </View>
          )}
        </If>
      </View>

      <View
        testID="ai-user-actions"
        class="self-end flex-row items-center gap-0.5 pr-1"
        style={{ height: 22, opacity: hovered() || copied() ? 1 : 0 }}
      >
        <View
          testID="ai-user-copy-btn"
          role="button"
          accessibilityLabel={copied() ? t("common.copied") : t("chat.copyPrompt")}
          tooltip={<SipTooltip label={() => copied() ? t("common.copied") : t("chat.copyPrompt")} />}
          onPress={() => void copyPrompt()}
          style={{ width: 22, height: 22, cursor: "pointer" }}
          class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
        >
          <Ico
            icon={copied() ? Check : Copy}
            size={12}
            class={copied() ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"}
          />
        </View>
        <If when={Boolean(props.onReuse)}>
          <View
            testID="ai-user-reuse-btn"
            role="button"
            accessibilityLabel={t("chat.reusePrompt")}
            tooltip={<SipTooltip label={() => t("chat.reusePrompt")} />}
            onPress={() => props.onReuse?.(props.content())}
            style={{ width: 22, height: 22, cursor: "pointer" }}
            class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
          >
            <Ico icon={PenLine} size={12} class="text-muted-foreground" />
          </View>
        </If>
        <If when={Boolean(props.onRetry)}>
          <View
            testID="ai-user-retry-btn"
            role="button"
            accessibilityLabel={t("chat.retryPrompt")}
            accessibilityState={{ disabled: Boolean(props.retryDisabled?.()) }}
            tooltip={<SipTooltip label={() => t("chat.retryPrompt")} />}
            onPress={() => {
              if (props.retryDisabled?.()) return;
              props.onRetry?.(props.content());
            }}
            style={{
              width: 22,
              height: 22,
              cursor: props.retryDisabled?.() ? "not-allowed" : "pointer",
              opacity: props.retryDisabled?.() ? 0.4 : 1,
            }}
            class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
          >
            <Ico icon={RotateCcw} size={12} class="text-muted-foreground" />
          </View>
        </If>
      </View>
    </View>
  );
}
