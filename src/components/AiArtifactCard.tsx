/**
 * [INPUT]: computed 缓存每次可见回复的分段与表格。depends on cleanup/Clipboard/signal/Text/View from "nsh", TextView from "nsh/base", aiArtifacts (AiArtifact, MindMapNode, splitAiArtifactSegments), markdownTable (ParsedMarkdownTable, splitMarkdownTables), ChatMarkdownTable, streamingReveal (createStreamingReveal), appStore (notify, openAiArtifactModal, sipSettings), bookStore (bookAppearance, bookServer), fonts (resolveBookWebFont), tokens (SIP_ACCENT), Icons, SipTooltip, AiChatEmptyIntro (AiStreamCaret)
 * [OUTPUT]: 无宿主回调时按回答收集可翻页图片。统一转发视频编辑、换画幅、单镜重做与重绘，支持可选 fontFamily 透传至 SipUiCard。exports AiArtifactCard (inline interactive preview card for mindmap/svg/html artifacts inside AI chat bubbles) and AiArtifactMessage (drop-in Markdown + responsive table + Artifact renderer for Article, Media, Book, and Assistant AI Q&A)
 * [POS]: Shared AI Artifact presentation layer mounted inside all 3 AI chat panels; clicking expand opens global AiArtifactModal
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, Clipboard, colorScheme, computed, effect, Image, signal, Text, View, WebView } from "nsh";
import { TextView, type TextViewContextMenuSelectEvent, type TextViewMenuItem, type TextViewSelectionEvent } from "nsh/base";
import { showImageContextMenu } from "../utils/mediaContextMenu";
import { openDocumentImageLightbox, prepareDocumentImages, type ArticleImageItem } from "../utils/articleImages";
import { notify, openAiArtifactModal, sipSettings } from "../store/appStore";
import { bookAppearance, bookServer } from "../store/bookStore";
import {
  buildArtifactCanvasHtml,
  splitAiArtifactSegments,
  type AiArtifact,
  type MindMapNode,
} from "../utils/aiArtifacts";
import { resolveBookWebFont } from "../utils/fonts";
import {
  splitMarkdownTables,
  type ParsedMarkdownTable,
} from "../utils/markdownTable";
import { repairCjkBareUrls, repairStreamingMarkdown } from "../utils/streamingMarkdown";
import { createStreamingReveal } from "../utils/streamingReveal";
import { activeThemePalette, SIP_ACCENT } from "../utils/tokens";
import { AiStreamCaret } from "./AiChatEmptyIntro";
import { splitThinkingAndBody } from "./AiChatPrimitives";
import { AiImageArtifactCard } from "./AiImageArtifactCard";
import { AiVideoArtifactCard } from "./AiVideoArtifactCard";
import { ChatMarkdownTable } from "./ChatMarkdownTable";
import { SipUiCard, type SipUiCardScope } from "./SipUiCard";
import type { AiImageArtifactData } from "../utils/imageArtifacts";
import type { VideoEditHandler } from "../utils/videoArtifacts";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  GitBranch,
  Ico,
  Layers,
  Maximize2,
  Play,
} from "./Icons";
import { SipTooltip } from "./SipTooltip";

const BRANCH_DOT_COLORS = [
  "#D4631E",
  "#2D7A56",
  "#2E67A0",
  "#B07518",
  "#7E4B8E",
  "#237882",
] as const;

export const MAX_INLINE_WEBVIEWS = 4;
const activeInlineSlots = signal<string[]>([]);
let inlineSlotNonce = 0;

export function claimInlineWebViewSlot(slotId: string): void {
  activeInlineSlots.update((prev) => {
    if (prev[prev.length - 1] === slotId) return prev;
    const next = prev.filter((id) => id !== slotId);
    next.push(slotId);
    return next.length > MAX_INLINE_WEBVIEWS
      ? next.slice(-MAX_INLINE_WEBVIEWS)
      : next;
  });
}

export function releaseInlineWebViewSlot(slotId: string): void {
  activeInlineSlots.update((prev) =>
    prev.includes(slotId) ? prev.filter((id) => id !== slotId) : prev
  );
}

export function isInlineWebViewSlotActive(slotId: string): boolean {
  return activeInlineSlots().includes(slotId);
}

export function resetInlineWebViewSlotsForTest(): void {
  activeInlineSlots.set([]);
}

export interface AiArtifactCardProps {
  artifact: () => AiArtifact;
  cardScope?: SipUiCardScope;
  fontFamily?: string;
  onSeekSeconds?: (seconds: number) => void;
  onOpenSourceIndex?: (sourceIndex: number) => void;
  onLinkPress?: (event: { url: string }) => void;
  onDiscussItem?: (prompt: string, sourceQuote?: string) => void;
  onImagePress?: (event: { image: { src: string } }) => void;
  onEditVideo?: VideoEditHandler;
  onOpenImageRedraw?: (image: AiImageArtifactData) => void;
  onImageToVideo?: (image: AiImageArtifactData) => void;
}

export function AiArtifactCard(props: AiArtifactCardProps) {
  if (props.artifact().kind === "sip-ui" && props.artifact().sipUi) {
    return (
      <SipUiCard
        card={() => props.artifact().sipUi!}
        cardIndex={props.artifact().sipUiIndex ?? 0}
        scope={props.cardScope}
        fontFamily={props.fontFamily ?? sipSettings().fontFamily}
        onSeekSeconds={props.onSeekSeconds}
        onOpenSourceIndex={props.onOpenSourceIndex}
        onLinkPress={props.onLinkPress}
        onDiscussItem={props.onDiscussItem}
      />
    );
  }
  if (props.artifact().kind === "video" && props.artifact().video) {
    return (
      <AiVideoArtifactCard
        video={() => props.artifact().video!}
        onEdit={props.onEditVideo}
      />
    );
  }
  if (props.artifact().kind === "image" && props.artifact().image) {
    return (
      <AiImageArtifactCard
        image={() => props.artifact().image!}
        onImagePress={props.onImagePress}
        onOpenRedrawDialog={props.onOpenImageRedraw}
        onTurnIntoVideo={props.onImageToVideo}
      />
    );
  }
  const copied = signal(false);
  const collapsedIds = signal<Record<string, boolean>>({});
  const inlineSlotId = `inline-wv-${++inlineSlotNonce}`;

  effect(() => {
    const art = props.artifact();
    if (!art.streaming && (art.kind === "mermaid" || art.kind === "infographic")) {
      claimInlineWebViewSlot(inlineSlotId);
    }
  });

  cleanup(() => {
    releaseInlineWebViewSlot(inlineSlotId);
  });

  function toggleBranch(id: string) {
    collapsedIds.set({
      ...collapsedIds(),
      [id]: !collapsedIds()[id],
    });
  }

  async function copySource() {
    const code = props.artifact().code;
    if (!code) return;
    try {
      await Clipboard.writeText(code);
      copied.set(true);
      setTimeout(() => copied.set(false), 1600);
    } catch {
      notify("复制失败", "error");
    }
  }

  function openFullscreen() {
    const art = props.artifact();
    if (art.streaming) return;
    openAiArtifactModal(art, props.onSeekSeconds);
  }

  const kindLabel = () => {
    const k = props.artifact().kind;
    if (k === "mindmap") return "思维导图";
    if (k === "mermaid") return "Mermaid 图表";
    if (k === "infographic") return "矢量信息图";
    if (k === "svg") return "矢量图解";
    return "交互图解";
  };

  const kindIcon = () => {
    const k = props.artifact().kind;
    if (k === "mindmap" || k === "mermaid") return GitBranch;
    if (k === "svg" || k === "infographic") return Layers;
    return Code2;
  };

  const metaLine = () => {
    const art = props.artifact();
    if (art.kind === "mindmap" && art.mindmap) {
      if (art.streaming) {
        return `思维导图 · 已生成 ${art.mindmap.nodeCount} 节点`;
      }
      return `思维导图 · ${art.mindmap.branchCount} 分支 · ${art.mindmap.nodeCount} 节点`;
    }
    if (art.streaming) {
      return `正在构建${kindLabel()}…`;
    }
    return `${kindLabel()} · 点击放大交互与导出`;
  };

  const branches = (): MindMapNode[] =>
    props.artifact().mindmap?.root.children ?? [];

  return (
    <View
      testID={`ai-artifact-card-${props.artifact().kind}`}
      class="rounded-xl border border-border bg-muted/25 overflow-hidden my-1"
    >
      {/* Header bar */}
      <View class="flex-row items-center justify-between gap-2 px-3 py-2.5 border-b border-border/70 bg-card/70">
        <View class="flex-row items-center gap-2 min-w-0 flex-1">
          <View
            class="w-6 h-6 rounded-lg items-center justify-center shrink-0"
            style={{ backgroundColor: "rgba(212, 99, 30, 0.12)" }}
          >
            <Ico icon={kindIcon()} size={13} class="text-[#D4631E] dark:text-[#F08C4B]" />
          </View>
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="text-[12.5px] font-semibold text-foreground line-clamp-1">
              {props.artifact().title}
            </Text>
            <Text class="text-[11px] text-muted-foreground line-clamp-1">
              {metaLine()}
            </Text>
          </View>
        </View>

        <View class="flex-row items-center gap-1 shrink-0">
          <View
            role="button"
            onPress={() => void copySource()}
            style={{ cursor: "pointer" }}
            class="h-7 w-7 rounded-lg border border-border bg-card items-center justify-center hover:bg-accent active:opacity-75"
          >
            <SipTooltip
              label={() =>
                copied()
                  ? "已复制"
                  : props.artifact().kind === "mindmap"
                    ? "复制 Markdown 大纲"
                    : "复制源码"
              }
            />
            <Ico
              icon={copied() ? Check : Copy}
              size={12.5}
              class={copied() ? "text-[#2D7A56]" : "text-muted-foreground"}
            />
          </View>

          <If when={!props.artifact().streaming}>
            <View
              testID="ai-artifact-expand-btn"
              role="button"
              onPress={openFullscreen}
              style={{ cursor: "pointer", backgroundColor: SIP_ACCENT.mark }}
              class="h-7 px-2 rounded-lg flex-row items-center gap-1 hover:opacity-90 active:opacity-75"
            >
              <SipTooltip label="全屏交互查看与导出" />
              <Ico icon={Maximize2} size={11.5} class="text-white" />
              <Text class="text-[11px] font-semibold text-white">放大</Text>
            </View>
          </If>
        </View>
      </View>

      {/* Body preview */}
      <If
        when={!props.artifact().streaming}
        else={
          <View class="px-3.5 py-3 flex-row items-center gap-2">
            <AiStreamCaret />
            <Text class="text-[12px] text-muted-foreground">
              {props.artifact().kind === "mindmap"
                ? "正在生成交互式思维导图，完成后可直接缩放与导出…"
                : "正在生成交互图解，完成后可直接点击打开画布…"}
            </Text>
          </View>
        }
      >
        <If
          when={props.artifact().kind === "mindmap"}
          else={
            <If
              when={
                props.artifact().kind === "mermaid" ||
                props.artifact().kind === "infographic"
              }
              else={
                <View
                  role="button"
                  onPress={openFullscreen}
                  style={{ cursor: "pointer" }}
                  class="px-3.5 py-3 gap-2 hover:bg-accent/40 active:opacity-80"
                >
                  <Text class="text-[12px] text-foreground/85 leading-[19px]">
                    {props.artifact().kind === "svg"
                      ? "已生成矢量图解，支持无损缩放、拖拽与高清 PNG 导出。"
                      : "已生成交互式 HTML 图解（Artifact），支持在画布中直接交互并导出独立网页。"}
                  </Text>
                  <View class="flex-row items-center gap-1.5">
                    <Text
                      class="text-[11.5px] font-medium"
                      style={{ color: SIP_ACCENT.mark }}
                    >
                      点击打开全屏交互画布 →
                    </Text>
                  </View>
                </View>
              }
            >
              {/* Inline non-scrolling Mermaid / AntV Infographic preview (reactive LRU capped at 4 active WebViews, newest always wins) */}
              <If
                when={isInlineWebViewSlotActive(inlineSlotId)}
                else={
                  <View class="px-3.5 py-3 gap-2">
                    <Text class="text-[12px] text-foreground/85 leading-[19px]">
                      {props.artifact().kind === "mermaid"
                        ? "已生成 Mermaid 图表。为节省内存，较早的图表默认折叠为轻量占位。"
                        : "已生成矢量信息图。为节省内存，较早的图表默认折叠为轻量占位。"}
                    </Text>
                    <View class="flex-row items-center gap-2">
                      <View
                        role="button"
                        onPress={() => claimInlineWebViewSlot(inlineSlotId)}
                        style={{ cursor: "pointer" }}
                        class="h-7 px-2.5 rounded-lg border border-border bg-card flex-row items-center justify-center hover:bg-accent active:opacity-75"
                      >
                        <Text class="text-[11.5px] font-medium text-foreground">
                          展开行内预览
                        </Text>
                      </View>
                      <View
                        role="button"
                        onPress={openFullscreen}
                        style={{ cursor: "pointer" }}
                        class="h-7 px-2.5 rounded-lg flex-row items-center justify-center hover:bg-accent/50 active:opacity-75"
                      >
                        <Text class="text-[11.5px] font-medium" style={{ color: SIP_ACCENT.mark }}>
                          全屏画布 →
                        </Text>
                      </View>
                    </View>
                  </View>
                }
              >
                <View class="w-full">
                  <View
                    class="w-full"
                    style={{
                      height:
                        props.artifact().kind === "infographic"
                          ? 260
                          : props.artifact().mermaid?.diagramType === "mindmap" ||
                              props.artifact().mermaid?.diagramType === "flowchart" ||
                              props.artifact().mermaid?.diagramType === "architecture"
                            ? 280
                            : 240,
                    }}
                  >
                    <WebView
                      scrollable={false}
                      zoomable={false}
                      html={buildArtifactCanvasHtml(
                        props.artifact(),
                        activeThemePalette(),
                        colorScheme() === "dark",
                        bookServer()?.baseUrl,
                        {
                          fontFamily: sipSettings().fontFamily,
                          ...resolveBookWebFont(
                            sipSettings().fontFamily,
                            bookAppearance(),
                            bookServer()?.baseUrl
                          ),
                        },
                        { mode: "inline" }
                      )}
                      onMessage={(e) => {
                        try {
                          const msg = JSON.parse(e.data) as { type?: string };
                          if (msg.type === "openFullscreen") openFullscreen();
                        } catch {
                          // ignore malformed WebView message
                        }
                      }}
                      class="w-full h-full"
                    />
                  </View>
                  <View
                    role="button"
                    onPress={openFullscreen}
                    style={{ cursor: "pointer" }}
                    class="px-3 py-1.5 border-t border-border/60 bg-card/60 flex-row items-center justify-center hover:bg-accent/50 active:opacity-75"
                  >
                    <Text class="text-[11px] text-muted-foreground">
                      点击放大查看、缩放与导出高清 PNG →
                    </Text>
                  </View>
                </View>
              </If>
            </If>
          }
        >
          {/* Compact interactive 2-level outline tree inside narrow inspector */}
          <View class="px-3 py-2.5 gap-1.5">
            <Each of={branches()}>
              {(branch, bIdx) => {
                const dotColor = () =>
                  BRANCH_DOT_COLORS[bIdx() % BRANCH_DOT_COLORS.length];
                const hasKids = () => branch().children.length > 0;
                const isCollapsed = () => Boolean(collapsedIds()[branch().id]);

                return (
                  <View class="rounded-lg bg-card/75 border border-border/60 px-2.5 py-2 gap-1.5">
                    <View
                      role="button"
                      onPress={() => {
                        if (hasKids()) toggleBranch(branch().id);
                        else openFullscreen();
                      }}
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-1.5"
                    >
                      <If
                        when={hasKids()}
                        else={
                          <View
                            class="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: dotColor() }}
                          />
                        }
                      >
                        <Ico
                          icon={isCollapsed() ? ChevronRight : ChevronDown}
                          size={12}
                          class="text-muted-foreground shrink-0"
                        />
                        <View
                          class="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: dotColor() }}
                        />
                      </If>
                      <Text class="text-[12px] font-semibold text-foreground flex-1 leading-[18px]">
                        {branch().text}
                      </Text>
                      <If when={Boolean(branch().timeLabel && props.onSeekSeconds)}>
                        <View
                          role="button"
                          onPress={() => {
                            const sec = branch().timeSec;
                            if (typeof sec === "number") props.onSeekSeconds?.(sec);
                          }}
                          style={{ cursor: "pointer" }}
                          class="rounded-full bg-muted px-1.5 py-0.5 flex-row items-center gap-0.5 hover:bg-accent active:opacity-75"
                        >
                          <Ico icon={Play} size={9} class="text-muted-foreground" />
                          <Text class="text-[10px] font-mono text-muted-foreground">
                            {branch().timeLabel}
                          </Text>
                        </View>
                      </If>
                    </View>

                    <If when={hasKids() && !isCollapsed()}>
                      <View class="pl-4 gap-1">
                        <Each of={branch().children}>
                          {(leaf) => (
                            <View class="flex-row items-start gap-1.5">
                              <Text
                                class="text-[11px] leading-[17px] shrink-0"
                                style={{ color: dotColor() }}
                              >
                                •
                              </Text>
                              <Text class="text-[11.5px] text-foreground/85 flex-1 leading-[17px]">
                                {leaf().text}
                              </Text>
                              <If when={Boolean(leaf().timeLabel && props.onSeekSeconds)}>
                                <View
                                  role="button"
                                  onPress={() => {
                                    const sec = leaf().timeSec;
                                    if (typeof sec === "number") props.onSeekSeconds?.(sec);
                                  }}
                                  style={{ cursor: "pointer" }}
                                  class="rounded-full bg-muted px-1.5 py-0.5 flex-row items-center gap-0.5 shrink-0 hover:bg-accent active:opacity-75"
                                >
                                  <Ico icon={Play} size={9} class="text-muted-foreground" />
                                  <Text class="text-[10px] font-mono text-muted-foreground">
                                    {leaf().timeLabel}
                                  </Text>
                                </View>
                              </If>
                            </View>
                          )}
                        </Each>
                      </View>
                    </If>
                  </View>
                );
              }}
            </Each>

            <View
              role="button"
              onPress={openFullscreen}
              style={{ cursor: "pointer" }}
              class="pt-1 flex-row items-center justify-center gap-1 hover:opacity-80 active:opacity-65"
            >
              <Text class="text-[11px] text-muted-foreground">
                点击「放大查看」在全屏画布中缩放、折叠与导出高清 PNG
              </Text>
            </View>
          </View>
        </If>
      </If>
    </View>
  );
}

export interface AiArtifactMessageProps {
  markdown: () => string;
  streaming?: () => boolean;
  streamingCaret?: any;
  selectable?: boolean;
  styles?: Record<string, any>;
  class?: string;
  cardScope?: SipUiCardScope;
  fontFamily?: () => string;
  onImagePress?: (event: { image: { src: string } }) => void;
  onLinkPress?: (event: { url: string }) => void;
  contextMenu?: TextViewMenuItem[];
  onContextMenuSelect?: (event: TextViewContextMenuSelectEvent) => void;
  onSelectionChange?: (event: TextViewSelectionEvent) => void;
  onSeekSeconds?: (seconds: number) => void;
  onOpenSourceIndex?: (sourceIndex: number) => void;
  onDiscussItem?: (prompt: string, sourceQuote?: string) => void;
  onEditVideo?: VideoEditHandler;
  onOpenImageRedraw?: (image: AiImageArtifactData) => void;
  onImageToVideo?: (image: AiImageArtifactData) => void;
}

type MessageChunk =
  | { kind: "text"; content: string }
  | { kind: "image"; alt: string; src: string }
  | { kind: "table"; table: ParsedMarkdownTable };

// 独占一行的网络配图也使用原生菜单。保留行内图、链接、徽标与代码示例的排版。
const CHAT_IMAGE_RE = /^[ \t]{0,3}(`{3,}|~{3,})[^\n]*|!\[([^\]\n]{0,512})\]\((file:\/\/[^\n)]+\.(?:png|jpe?g|webp|gif|avif))\)|^[ \t]{0,3}!\[([^\]\n]{0,512})\]\((https?:\/\/[^\s)]+)\)[ \t]*$/gim;

function encodeFileUrl(raw: string): string {
  return raw.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

function splitChatImages(markdown: string): MessageChunk[] {
  if (!markdown.includes("![")) return [{ kind: "text", content: markdown.trim() || markdown }];
  const out: MessageChunk[] = [];
  let lastIndex = 0;
  CHAT_IMAGE_RE.lastIndex = 0;
  let fence = "";
  let m: RegExpExecArray | null;
  while ((m = CHAT_IMAGE_RE.exec(markdown)) !== null) {
    if (m[1]) {
      if (!fence) fence = m[1];
      else if (m[1].startsWith(fence) && m[0].trim() === m[1]) fence = "";
      continue;
    }
    if (fence) continue;
    const before = markdown.slice(lastIndex, m.index).trim();
    if (before) out.push({ kind: "text", content: before });
    const alt = (m[2] ?? m[4] ?? "").trim();
    const src = m[5] ?? encodeFileUrl((m[3] ?? "").trim());
    if (src) out.push({ kind: "image", alt, src });
    lastIndex = m.index + m[0].length;
  }
  const tail = markdown.slice(lastIndex).trim();
  if (tail) out.push({ kind: "text", content: tail });
  return out.length > 0 ? out : [{ kind: "text", content: markdown }];
}

function splitMarkdownChunks(markdown: string): MessageChunk[] {
  const out: MessageChunk[] = [];
  for (const part of splitMarkdownTables(markdown)) {
    if (part.kind === "table") {
      out.push(part);
    } else {
      out.push(...splitChatImages(part.content));
    }
  }
  return out.length > 0 ? out : [{ kind: "text", content: markdown }];
}

function ChatGeneratedImageCard(props: {
  src: () => string;
  alt: () => string;
  onPress?: () => void;
}) {
  const aspect = signal(1);
  const boxWidth = signal(280);
  const imgHeight = () => {
    const w = Math.max(180, boxWidth());
    const r = aspect();
    return Math.max(140, Math.min(460, Math.round(w / Math.max(0.45, Math.min(2.4, r)))));
  };

  return (
    <View
      onLayout={(e) => {
        if (e.bounds.size.width > 80) boxWidth.set(Math.floor(e.bounds.size.width));
      }}
      testID="chat-markdown-image"
      onPress={props.onPress}
      onContextMenu={e => showImageContextMenu({ src: props.src(), title: props.alt(), onZoom: props.onPress }, e.pagePosition)}
      role="button"
      style={{ cursor: "pointer" }}
      class="w-full rounded-xl overflow-hidden border border-border bg-muted/40 my-1 active:opacity-90"
    >
      <Image
        src={props.src()}
        onLoad={(e) => {
          if (e.size.width > 0 && e.size.height > 0) {
            aspect.set(e.size.width / e.size.height);
          }
        }}
        style={{ width: boxWidth(), height: imgHeight(), pointerEvents: "none" }}
        class="object-contain"
      />
    </View>
  );
}

/**
 * Drop-in replacement for <TextView markdown={...} /> in AI chat bubbles:
 * renders standard Markdown via TextView, upgrades local generated file:// images into crisp clickable native Image cards,
 * and upgrades mindmap/svg/html/video blocks into AiArtifactCard.
 */
export function AiArtifactMessage(props: AiArtifactMessageProps) {
  const revealed = createStreamingReveal(
    () => splitThinkingAndBody(props.markdown()).body,
    () => Boolean(props.streaming?.())
  );
  cleanup(() => revealed.dispose());
  const segments = computed(() =>
    splitAiArtifactSegments(
      revealed.text(),
      Boolean(props.streaming?.()),
      props.cardScope?.anchorValidator
    ));

  // 点击时再解析这一条回答。排除思考区、代码块和其他会话的图片。
  function openImage(event: { image: { src: string } }) {
    if (props.onImagePress) return props.onImagePress(event);
    const items: ArticleImageItem[] = [];
    for (const segment of segments()) {
      if (segment.kind === "artifact") {
        const image = segment.artifact.image;
        if (image) items.push({ src: image.fileUrl, caption: image.title ?? null });
      } else if (segment.content.includes("![")) {
        for (const chunk of splitMarkdownChunks(segment.content)) {
          if (chunk.kind === "image") items.push({ src: chunk.src, caption: chunk.alt });
          if (chunk.kind === "text" && chunk.content.includes("![")) {
            items.push(...prepareDocumentImages(TextView.parse(chunk.content)).images);
          }
        }
      }
    }
    openDocumentImageLightbox(items, event.image.src);
  }

  const mergedStyles = () => ({
    ...(props.styles ?? {}),
    blockquote: {
      borderLeftWidth: 0,
      borderStartWidth: 0,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 8,
      ...((props.styles?.blockquote as Record<string, unknown> | undefined) ?? {}),
    },
  });

  return (
    <View class="w-full min-w-0 gap-1.5">
      <Each of={segments()} key="index">
        {(seg, idx) => {
          const isLast = () => idx() === segments().length - 1;
          const chunks = computed(() => {
            const part = seg();
            if (part.kind !== "text") return [];
            const raw = part.content;
            const prepared =
              props.streaming?.() && isLast()
                ? repairStreamingMarkdown(raw)
                : repairCjkBareUrls(raw);
            return splitMarkdownChunks(prepared);
          });
          return (
            <If
              when={seg().kind === "artifact"}
              else={
                <View class="w-full min-w-0 gap-1.5">
                  <Each of={chunks()} key="index">
                    {(chunk, cIdx) => {
                      const isLastChunk = () => isLast() && cIdx() === chunks().length - 1;
                      return (
                        <If
                          when={chunk().kind === "image"}
                          else={
                            <If
                              when={chunk().kind === "table"}
                              else={
                                <TextView
                                  markdown={(chunk() as { kind: "text"; content: string }).content}
                                  selectable
                                  options={{ streaming: Boolean(props.streaming?.() && isLastChunk()) }}
                                  onImagePress={openImage}
                                  onLinkPress={props.onLinkPress}
                                  contextMenu={props.contextMenu}
                                  onContextMenuSelect={props.onContextMenuSelect}
                                  onSelectionChange={props.onSelectionChange}
                                  streamingCaret={
                                    props.streaming?.() && isLastChunk()
                                      ? props.streamingCaret
                                      : undefined
                                  }
                                  styles={mergedStyles()}
                                  class={props.class ?? "text-foreground"}
                                />
                              }
                            >
                              <View class="w-full min-w-0 gap-1">
                                <ChatMarkdownTable
                                  table={() => (chunk() as { kind: "table"; table: ParsedMarkdownTable }).table}
                                  styles={mergedStyles()}
                                  class={props.class}
                                  onLinkPress={props.onLinkPress}
                                  contextMenu={props.contextMenu}
                                  onContextMenuSelect={props.onContextMenuSelect}
                                  onSelectionChange={props.onSelectionChange}
                                />
                                <If when={Boolean(props.streaming?.() && isLastChunk() && props.streamingCaret)}>
                                  <View class="flex-row items-center">{props.streamingCaret}</View>
                                </If>
                              </View>
                            </If>
                          }
                        >
                          <ChatGeneratedImageCard
                            src={() => (chunk() as { kind: "image"; src: string }).src}
                            alt={() => (chunk() as { kind: "image"; alt: string }).alt}
                            onPress={() =>
                              openImage({
                                image: { src: (chunk() as { kind: "image"; src: string }).src },
                              })
                            }
                          />
                        </If>
                      );
                    }}
                  </Each>
                </View>
              }
            >
              <AiArtifactCard
                artifact={() => (seg() as { kind: "artifact"; artifact: AiArtifact }).artifact}
                cardScope={props.cardScope}
                fontFamily={props.fontFamily?.()}
                onSeekSeconds={props.onSeekSeconds}
                onOpenSourceIndex={props.onOpenSourceIndex}
                onLinkPress={props.onLinkPress}
                onDiscussItem={props.onDiscussItem}
                onImagePress={openImage}
                onEditVideo={props.onEditVideo}
                onOpenImageRedraw={props.onOpenImageRedraw}
                onImageToVideo={props.onImageToVideo}
              />
            </If>
          );
        }}
      </Each>
    </View>
  );
}
