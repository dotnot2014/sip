/**
 * [INPUT]: Popup 在根层显示菜单。SIP_ACCENT 提供品牌橙。depends on nsh primitives (Animated, AnimatedValue, cleanup, effect, signal, Text, View), appStore (escapeDismissTick), Icons, SipPixelFriend, aiArtifacts
 * [OUTPUT]: exports PromptStarter, ARTICLE_PROMPTS, MEDIA_PROMPTS, BOOK_PROMPTS, AiStreamCaret, AiChatEmptyIntro (4-pill default + ↻ 换一批 second page across article/media/book with native video generation trigger), and AiQuickPromptMenu
 * [POS]: Shared Q&A visual design layer used by ArticleReader, MediaCompanionPanel, and BookReaderInspector
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Popup, popupAnchor } from "./Popup";
import { SIP_ACCENT } from "../utils/tokens";
import { Animated, AnimatedValue, cleanup, effect, signal, Text, View } from "nsh";
import type { JSX } from "nsh/jsx-runtime";
import { SipPixelFriend } from "./SipPixelFriend";
import { escapeDismissTick } from "../store/appStore";
import {
  buildMindMapPrompt,
  buildVisualArtifactPrompt,
} from "../utils/aiArtifacts";
import {
  BookOpen,
  Clapperboard,
  Code2,
  Feather,
  GitBranch,
  GraduationCap,
  Ico,
  Layers,
  MessageSquare,
  RefreshCw,
} from "./Icons";

export interface PromptStarter {
  id: string;
  title: string;
  sub: string;
  prompt: string;
  icon: string;
  /** Special native action (e.g. direct video generation) instead of plain text Q&A. */
  action?: "video";
}

const QUIZ_PROMPT =
  "请基于当前内容的核心概念，出 3 道检验真正理解的选择或简答自测题（由浅入深，避免死记硬背的细节题）。先只列出题目与选项，把参考答案和简短解析放在最底部「参考答案」区，方便我先自己思考。";

const SHARE_POST_PROMPT =
  "请把当前内容最有启发的一个洞见，改写成一篇适合发 X / 即刻 / 朋友圈的 250~350 字高密度分享短文：用反直觉或具象场景开头，中段讲透核心逻辑，结尾留一个值得讨论的启发句。";

const REDTEAM_PROMPT =
  "请扮演最挑剔的领域专家（红队），用编号列表对当前内容的核心论点提出 3 个最有力的反方观点、现实反例或潜在逻辑漏洞，并评估作者是否给出了足够回应（不要用表格）。";

/**
 * Page 1 (0..3): Core 4 modalities — Summary, MindMap, Interactive Artifact, Video.
 * Page 2 (4..7): Deep Thinking & Output — Feynman, Red-Team, Active Recall Quiz, Share Post.
 */
export const ARTICLE_PROMPTS: readonly PromptStarter[] = [
  {
    id: "core",
    title: "提炼核心观点",
    sub: "快速抓出全文最值得记住的 3 条结论与依据",
    prompt: "请用清晰的编号列表，帮我提炼这篇文章最核心的 3 条观点，每条先给加粗结论，再附 1–2 句文中支撑它的关键事实或数据（不要用表格）。",
    icon: BookOpen,
  },
  {
    id: "mindmap",
    title: "生成思维导图",
    sub: "梳理全文层级脉络，支持点击放大、折叠与导出高清图",
    prompt: buildMindMapPrompt("article"),
    icon: GitBranch,
  },
  {
    id: "artifact",
    title: "生成交互图解",
    sub: "把核心机制、对比或时间线做成可交互可视化卡片",
    prompt: buildVisualArtifactPrompt("article"),
    icon: Code2,
  },
  {
    id: "video",
    title: "生成讲解视频",
    sub: "把文章核心观点与案例制成知识讲解短视频",
    prompt: "根据原文生成讲解视频",
    icon: Clapperboard,
    action: "video",
  },
  {
    id: "simple",
    title: "费曼大白话讲透",
    sub: "剥离专业术语，用生活类比讲清底层机制",
    prompt: "请剥离专业术语，用通俗生动的大白话把这篇文章最核心的思想讲给我听，可以举一个生活里的类比。",
    icon: MessageSquare,
  },
  {
    id: "critique",
    title: "红队反方挑战",
    sub: "检验作者假设，指出可能忽略的反例与边界",
    prompt: REDTEAM_PROMPT,
    icon: Layers,
  },
  {
    id: "quiz",
    title: "3 题核心自测",
    sub: "主动回忆检验理解，答案附在底部",
    prompt: QUIZ_PROMPT,
    icon: GraduationCap,
  },
  {
    id: "share",
    title: "提炼为分享短文",
    sub: "改写成适合发 X / 即刻 / 朋友圈的高密度笔记",
    prompt: SHARE_POST_PROMPT,
    icon: Feather,
  },
];

export const MEDIA_PROMPTS: readonly PromptStarter[] = [
  {
    id: "core",
    title: "提炼核心观点",
    sub: "梳理嘉宾最关键的判断、论据与原话亮点",
    prompt: "请结合整期完整逐字稿，用编号列表帮我总结本期最核心的 3-5 个观点，每条先给加粗结论，再附上嘉宾最具洞察力的原话表达（不要用表格）。",
    icon: BookOpen,
  },
  {
    id: "mindmap",
    title: "生成思维导图",
    sub: "按议题脉络生成交互导图，带原声时间戳可一键跳转",
    prompt: buildMindMapPrompt("media"),
    icon: GitBranch,
  },
  {
    id: "artifact",
    title: "生成交互图解",
    sub: "将节目框架、分歧对比或案例做成交互式可视化卡片",
    prompt: buildVisualArtifactPrompt("media"),
    icon: Code2,
  },
  {
    id: "video",
    title: "生成讲解视频",
    sub: "基于节目原文与核心观点制作知识讲解短视频",
    prompt: "根据节目原文生成讲解视频",
    icon: Clapperboard,
    action: "video",
  },
  {
    id: "simple",
    title: "费曼大白话讲透",
    sub: "3 分钟读懂整期背景、分歧与最终结论",
    prompt: "请用通俗清晰的话，帮我快速讲清楚这期节目在讨论什么问题、嘉宾有哪些核心分歧，以及最后的结论是什么。",
    icon: MessageSquare,
  },
  {
    id: "critique",
    title: "红队反方挑战",
    sub: "审视嘉宾核心观点，提出反例与潜在盲点",
    prompt: REDTEAM_PROMPT,
    icon: Layers,
  },
  {
    id: "quiz",
    title: "3 题核心自测",
    sub: "用 3 道启发题检验这期是否真正听懂",
    prompt: QUIZ_PROMPT,
    icon: GraduationCap,
  },
  {
    id: "share",
    title: "提炼为分享短文",
    sub: "把最有启发的洞见写成高密度社交短文",
    prompt: SHARE_POST_PROMPT,
    icon: Feather,
  },
];

export const BOOK_PROMPTS: readonly PromptStarter[] = [
  {
    id: "core",
    title: "提炼本章要点",
    sub: "抓出当前章节最核心的论证与关键事实",
    prompt: "请结合当前章节内容，用编号列表提炼最核心的 3-5 个论点与支撑案例，并标出最值得记住的关键词（不要用表格）。",
    icon: BookOpen,
  },
  {
    id: "mindmap",
    title: "生成思维导图",
    sub: "梳理当前章节层级脉络与论点关系",
    prompt: buildMindMapPrompt("book"),
    icon: GitBranch,
  },
  {
    id: "artifact",
    title: "生成交互图解",
    sub: "把章节核心框架、对比或时间线做成交互卡片",
    prompt: buildVisualArtifactPrompt("book"),
    icon: Code2,
  },
  {
    id: "video",
    title: "生成讲解视频",
    sub: "基于当前章节核心内容制作知识讲解短视频",
    prompt: "根据本章原文生成讲解视频",
    icon: Clapperboard,
    action: "video",
  },
  {
    id: "simple",
    title: "费曼大白话讲透",
    sub: "用生活类比把复杂概念讲清楚",
    prompt: "请用费曼学习法，把当前章节最核心的原理用通俗大白话讲透，举一个贴近生活的类比。",
    icon: MessageSquare,
  },
  {
    id: "critique",
    title: "红队反方挑战",
    sub: "审视作者论证的隐含前提与适用边界",
    prompt: REDTEAM_PROMPT,
    icon: Layers,
  },
  {
    id: "quiz",
    title: "3 题核心自测",
    sub: "主动回忆检验本章是否真正读懂",
    prompt: QUIZ_PROMPT,
    icon: GraduationCap,
  },
  {
    id: "share",
    title: "提炼为分享短文",
    sub: "把本章最有启发的洞见写成可分享的读书笔记",
    prompt: SHARE_POST_PROMPT,
    icon: Feather,
  },
];

export function getPromptStarters(kind: "article" | "media" | "book"): readonly PromptStarter[] {
  if (kind === "media") return MEDIA_PROMPTS;
  if (kind === "book") return BOOK_PROMPTS;
  return ARTICLE_PROMPTS;
}

/**
 * Breathing orange inline streaming caret for NSH TextView `streamingCaret`.
 */
export function AiStreamCaret() {
  const pulse = new AnimatedValue(0);
  const anim = Animated.loop(
    Animated.keyframes(pulse, {
      keyframes: [0, 1],
      duration: 900,
      iterations: 1,
    })
  );
  void anim.start();
  cleanup(() => anim.stop());

  const opacity = pulse.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [0.25, 1, 0.25],
  });

  return (
    <View
      style={{
        width: 6,
        height: 15,
        borderRadius: 2,
        backgroundColor: SIP_ACCENT.mark,
        opacity,
        marginLeft: 3,
      }}
    />
  );
}

/**
 * Minimal, airy ChatGPT / Claude-style empty Q&A state:
 * compact centered octopus + short title + strictly 4 clean suggestion pills + quiet "换一批" toggle.
 */
export function AiChatEmptyIntro(props: {
  kind: "article" | "media" | "book";
  title?: () => string;
  desc?: () => string;
  disabled?: () => boolean;
  waitNote?: () => string | null;
  waitBanner?: () => JSX.Element | null;
  onSelect: (prompt: string) => void;
  onGenerateVideo?: () => void;
}) {
  const page = signal(0);
  const allStarters = () => {
    const base = getPromptStarters(props.kind);
    return props.onGenerateVideo ? base : base.filter((item) => item.action !== "video");
  };
  const pageCount = () => Math.max(1, Math.ceil(allStarters().length / 4));
  const visibleStarters = () => {
    const list = allStarters();
    const start = (page() % pageCount()) * 4;
    return list.slice(start, start + 4);
  };

  const defaultTitle =
    props.kind === "article"
      ? "问问这篇文章"
      : props.kind === "media"
        ? "问问这期节目"
        : "AI 伴读问答";
  const defaultDesc =
    props.kind === "article"
      ? "围绕全文直接发问，或点下方快速开始"
      : props.kind === "media"
        ? "结合逐字稿直接发问，或点下方快速开始"
        : "自动附带当前页或全文；划选文字即可替换上下文";

  return (
    <View class="w-full py-9 px-3 items-center gap-4">
      {/* Calm Centered Intro Header */}
      <View class="items-center gap-2">
        <SipPixelFriend kind="chat" compact />
        <Text class="text-[15px] font-semibold tracking-tight text-foreground text-center">
          {props.title?.() ?? defaultTitle}
        </Text>
        <Text class="text-[12px] text-muted-foreground text-center leading-[18px] max-w-[300px]">
          {props.desc?.() ?? defaultDesc}
        </Text>
      </View>

      {props.waitBanner ? props.waitBanner() : null}

      <If when={!props.waitBanner && Boolean(props.waitNote?.())}>
        <View class="rounded-full bg-secondary/75 border border-border/80 px-3 py-1 max-w-[340px]">
          <Text class="text-[11.5px] text-muted-foreground text-center line-clamp-1">
            {props.waitNote?.()}
          </Text>
        </View>
      </If>

      {/* Strictly 4 Clean Suggestion Pills (Zero Vertical Bloat) */}
      <View class="w-full flex-row flex-wrap items-center justify-center gap-2" style={{ maxWidth: 340 }}>
        <Each of={visibleStarters()}>
          {(item) => {
            const isDisabled = () => Boolean(props.disabled?.());
            return (
              <View
                onPress={() => {
                  if (isDisabled()) return;
                  if (item().action === "video" && props.onGenerateVideo) {
                    props.onGenerateVideo();
                    return;
                  }
                  props.onSelect(item().prompt);
                }}
                role="button"
                style={{
                  cursor: isDisabled() ? "default" : "pointer",
                  opacity: isDisabled() ? 0.5 : 1,
                }}
                class="flex-row items-center gap-1.5 rounded-full border border-border bg-card hover:bg-accent px-3 py-1.5 active:opacity-75"
              >
                <Ico icon={item().icon} size={12} class={SIP_ACCENT.icon} />
                <Text class="text-[12px] text-foreground">{item().title}</Text>
              </View>
            );
          }}
        </Each>
      </View>

      {/* Quiet Secondary Action Row: Rotate 4-pack + Slash/Plus hint */}
      <View class="flex-row items-center justify-center gap-2">
        <If when={pageCount() > 1}>
          <View
            role="button"
            onPress={() => page.update((p) => (p + 1) % pageCount())}
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-1 rounded-full px-2 py-0.5 hover:bg-accent active:opacity-75"
          >
            <Ico icon={RefreshCw} size={11} class="text-muted-foreground" />
            <Text class="text-[11px] text-muted-foreground">换一批</Text>
          </View>
          <Text class="text-[11px] text-muted-foreground/50">·</Text>
        </If>
        <Text class="text-[11px] text-muted-foreground/80">
          输入 / 或点 + 查看全部模板
        </Text>
      </View>
    </View>
  );
}

/**
 * Compact Quick-Prompt Menu tucked quietly in the Composer bar once chat has started.
 */
export function AiQuickPromptMenu(props: {
  kind: "article" | "media" | "book";
  disabled?: () => boolean;
  onSelect: (prompt: string) => void;
  onGenerateVideo?: () => void;
}) {
  const openAnchor = popupAnchor();
  const open = signal(false);
  let lastEsc = escapeDismissTick();

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEsc) {
      lastEsc = t;
      open.set(false);
    }
  });

  const list = () => {
    const base = getPromptStarters(props.kind);
    return props.onGenerateVideo ? base : base.filter((item) => item.action !== "video");
  };

  return (
    <View class="relative">
      <View
        ref={openAnchor.ref}
        onPress={() => {
          if (!props.disabled?.()) open.update((v) => !v);
        }}
        role="button"
        style={{ cursor: props.disabled?.() ? "default" : "pointer" }}
        class={
          open()
            ? "flex-row items-center gap-1 rounded-lg border border-border bg-card px-2 py-1"
            : "flex-row items-center gap-1 rounded-lg border border-transparent hover:bg-accent px-2 py-1 active:opacity-75"
        }
      >
        <Ico icon={Feather} size={11} class="text-muted-foreground" />
        <Text class="text-[11px] text-muted-foreground">提问模板</Text>
      </View>

      <If when={open()}>
        <Popup anchor={openAnchor} close={() => open.set(false)} above>
          <View
            class="rounded-xl border border-border bg-card overflow-hidden shadow-xl"
            style={{ width: 248 }}
          >
            <Each of={[...list()]}>
              {(item, idx) => (
                <View
                  onPress={() => {
                    open.set(false);
                    if (item().action === "video" && props.onGenerateVideo) {
                      props.onGenerateVideo();
                      return;
                    }
                    props.onSelect(item().prompt);
                  }}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class={
                    idx() > 0
                      ? "flex-row items-center gap-2.5 px-3 py-2 border-t border-[#F2F0EC] dark:border-[#262522] hover:bg-accent active:opacity-75"
                      : "flex-row items-center gap-2.5 px-3 py-2 hover:bg-accent active:opacity-75"
                  }
                >
                  <Ico icon={item().icon} size={12} class={SIP_ACCENT.icon} />
                  <Text class="flex-1 min-w-0 line-clamp-1 text-[12px] text-foreground">
                    {item().title}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </Popup>
      </If>
    </View>
  );
}
