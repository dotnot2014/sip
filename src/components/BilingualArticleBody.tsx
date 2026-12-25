/**
 * [INPUT]: 原文先通过阅读主题的字色校验，再加入译文；支持 html 与 markdown 两种源格式。depends on colorScheme/computed/effect/signal/Text/View from "nsh", TextView/TextViewBlock/TextViewDocument/TextViewInline/TextViewProps from "nsh/base", HighlightItem/BilingualDisplayMode/BilingualOrder/BilingualStyle from "../types", extractTranslatableBlocks/BilingualSourceFormat from "../utils/bilingual", applyHighlightsToDocument from "../utils/textHighlights", and prepareDocumentImages/openDocumentImageLightbox from "../utils/articleImages"
 * [OUTPUT]: exports BilingualArticleBody and buildUnifiedBilingualDocument rendering publication-grade line-by-line/paragraph-by-paragraph bilingual content inside a single selectable TextView (so both original text and Chinese translations are freely selectable and support continuous multi-paragraph drag selection across subtle/tint/paper/zh/orig modes, with selectable revealed TextView blocks in blur mode, zero left vertical bars, and unified image Lightbox support)
 * [POS]: Replaces multi-TextView / non-selectable Text bilingual rendering inside ArticleReader and HnReaderPane while preserving full cross-paragraph selection, lookup, links, inline image Lightbox zoom, and persistent colored highlights
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { colorScheme, computed, effect, signal, Text, View } from "nsh";
import {
  TextView,
  type TextViewBlock,
  type TextViewDocument,
  type TextViewInline,
  type TextViewProps,
} from "nsh/base";
import type {
  BilingualDisplayMode,
  BilingualOrder,
  BilingualStyle,
  HighlightItem,
  ScannedWordItem,
} from "../types";
import {
  type ArticleImageItem,
  openDocumentImageLightbox,
  prepareDocumentImages,
} from "../utils/articleImages";
import {
  type BilingualSourceFormat,
  extractTranslatableBlocks,
  type TranslatableBlock,
} from "../utils/bilingual";
import { applyDifficultWordsToDocument } from "../utils/difficultWords";
import { normalizeText } from "../utils/highlightAnchor";
import { applyHighlightsToDocument, extractDocumentPlainText } from "../utils/textHighlights";
import { activeThemePalette } from "../utils/tokens";

export interface BilingualArticleBodyProps {
  rawHtml: () => string;
  format?: () => BilingualSourceFormat;
  baseUrl?: () => string | null;
  origPlainText?: () => string;
  translations: () => Record<string, string>;
  mode: () => BilingualDisplayMode;
  order: () => BilingualOrder;
  style: () => BilingualStyle;
  busy: () => boolean;
  fontFamily: () => string;
  fontSize: () => number;
  lineHeight: () => number;
  highlights: () => HighlightItem[];
  difficultWords?: () => ScannedWordItem[];
  textStyles: () => TextViewProps["styles"];
  contextMenu: () => TextViewProps["contextMenu"];
  onSelectionChange: TextViewProps["onSelectionChange"];
  onContextMenuSelect: TextViewProps["onContextMenuSelect"];
  onRegisterBlockSelectForTest?: (
    fn: (blockIdx: number, e: { text: string; start?: number | null; dragging: boolean }) => void
  ) => void;
}

export interface PreparedBilingualItem {
  blk: TranslatableBlock;
  preparedDoc: TextViewDocument;
}

function buildChineseInlines(
  zh: string,
  opts: {
    primaryZh: boolean;
    inkColor: string;
  }
): TextViewInline[] {
  const inner: TextViewInline[] = opts.primaryZh
    ? [{ type: "text", text: zh }]
    : [{ type: "small", content: [{ type: "text", text: zh }] }];
  return opts.primaryZh
    ? inner
    : [{ type: "textStyle", color: opts.inkColor, content: inner }];
}

function buildChineseAstBlock(
  zh: string,
  opts: {
    primaryZh: boolean;
    style: BilingualStyle;
    inkColor: string;
  }
): TextViewBlock {
  const para: TextViewBlock = {
    type: "paragraph",
    content: buildChineseInlines(zh, opts),
  };
  if (opts.style === "paper") {
    return { type: "blockquote", children: [para] };
  }
  return para;
}

function mergeBilingualBlock(
  orig: TextViewBlock,
  zhInlines: TextViewInline[],
  isZhFirst: boolean
): TextViewBlock | null {
  if (orig.type === "paragraph") {
    return {
      ...orig,
      content: isZhFirst
        ? [...zhInlines, { type: "break" }, ...orig.content]
        : [...orig.content, { type: "break" }, ...zhInlines],
    };
  }
  if (orig.type === "heading") {
    return {
      ...orig,
      content: isZhFirst
        ? [...zhInlines, { type: "break" }, ...orig.content]
        : [...orig.content, { type: "break" }, ...zhInlines],
    };
  }
  if (orig.type === "blockquote" && orig.children.length === 1) {
    const inner = mergeBilingualBlock(orig.children[0], zhInlines, isZhFirst);
    if (inner) {
      return { ...orig, children: [inner] };
    }
  }
  if (
    orig.type === "list" &&
    orig.items.length === 1 &&
    orig.items[0]!.children.length === 1
  ) {
    const item = orig.items[0]!;
    const inner = mergeBilingualBlock(item.children[0]!, zhInlines, isZhFirst);
    if (inner) {
      return { ...orig, items: [{ ...item, children: [inner] }] };
    }
  }
  return null;
}

function muteOriginalBlocks(blocks: TextViewBlock[], mutedColor: string): TextViewBlock[] {
  return blocks.map((b) => {
    if (b.type === "paragraph") {
      return {
        ...b,
        content: [{ type: "textStyle", color: mutedColor, content: b.content }],
      };
    }
    if (b.type === "heading") {
      return {
        ...b,
        content: [{ type: "textStyle", color: mutedColor, content: b.content }],
      };
    }
    if (b.type === "blockquote") {
      return { ...b, children: muteOriginalBlocks(b.children, mutedColor) };
    }
    if (b.type === "list") {
      return {
        ...b,
        items: b.items.map((item) => ({
          ...item,
          children: muteOriginalBlocks(item.children, mutedColor),
        })),
      };
    }
    return b;
  });
}

/**
 * Merges all original blocks and Chinese translation blocks into a single contiguous `TextViewDocument`
 * so users can select Chinese translations and drag-select seamlessly across multiple lines and paragraphs.
 */
export function buildUnifiedBilingualDocument(
  items: PreparedBilingualItem[],
  opts: {
    translations: Record<string, string>;
    mode: BilingualDisplayMode;
    order: BilingualOrder;
    style: BilingualStyle;
    mutedColor: string;
    accentColor: string;
    inkColor: string;
  }
): TextViewDocument {
  const blocks: TextViewBlock[] = [];
  const isZhFirst = opts.order === "zh-first";
  const primaryZh = isZhFirst || opts.mode === "zh";
  const zhInk = primaryZh
    ? opts.inkColor
    : opts.style === "tint"
      ? opts.accentColor
      : opts.mutedColor;

  for (const item of items) {
    const zh = opts.translations[item.blk.plainText]?.trim() ?? "";
    const showOrig = opts.mode !== "zh" || !item.blk.translatable || !zh;
    const showZh = opts.mode !== "orig" && item.blk.translatable && Boolean(zh);
    const quietOrig = opts.mode === "bilingual" && isZhFirst && Boolean(zh);
    const origBlocks = quietOrig
      ? muteOriginalBlocks(item.preparedDoc.blocks, opts.mutedColor)
      : item.preparedDoc.blocks;
    const zhInlines = showZh
      ? buildChineseInlines(zh, {
          primaryZh,
          inkColor: zhInk,
        })
      : null;

    if (
      zhInlines &&
      showOrig &&
      opts.mode === "bilingual" &&
      opts.style !== "paper" &&
      origBlocks.length === 1
    ) {
      const merged = mergeBilingualBlock(origBlocks[0], zhInlines, isZhFirst);
      if (merged) {
        blocks.push(merged);
        continue;
      }
    }

    const zhBlock = showZh
      ? buildChineseAstBlock(zh, {
          primaryZh,
          style: opts.style,
          inkColor: zhInk,
        })
      : null;

    if (zhBlock && isZhFirst && opts.mode === "bilingual") {
      blocks.push(zhBlock);
    }
    if (showOrig) {
      blocks.push(...origBlocks);
    }
    if (zhBlock && (!isZhFirst || opts.mode !== "bilingual")) {
      blocks.push(zhBlock);
    }
  }

  return { blocks };
}

export function computeBilingualBlockOffsets(
  blockPlainTexts: readonly string[],
  origPlainText?: string
): number[] {
  const origNorm = origPlainText ? normalizeText(origPlainText) : "";
  const offsets: number[] = [];
  let cursor = 0;
  for (const rawBlock of blockPlainTexts) {
    const blockNorm = normalizeText(rawBlock);
    if (origNorm && blockNorm) {
      const found = origNorm.indexOf(blockNorm, cursor);
      if (found >= 0) {
        offsets.push(found);
        cursor = found + blockNorm.length;
        continue;
      }
    }
    offsets.push(cursor);
    cursor += blockNorm.length + 1;
  }
  return offsets;
}

export function BilingualArticleBody(props: BilingualArticleBodyProps) {
  const revealedMap = signal<Record<number, boolean>>({});

  // Reset per-paragraph blur reveal state when switching articles
  effect(() => {
    const _src = props.rawHtml();
    revealedMap.set({});
  });

  const parsedBlocks = computed(() => {
    const fmt = props.format?.() ?? "html";
    return extractTranslatableBlocks(props.rawHtml(), fmt).blocks.map((blk) => ({
      blk,
      parsed: fmt === "markdown" ? TextView.parse(blk.rawHtml) : TextView.parseHtml(blk.rawHtml),
    }));
  });
  const preparedState = computed(() => {
    const colors = activeThemePalette();
    const base = props.baseUrl?.() ?? null;
    const allImages: ArticleImageItem[] = [];
    const seen = new Set<string>();
    const items: PreparedBilingualItem[] = parsedBlocks().map(({ blk, parsed }) => {
      const prepared = prepareDocumentImages(parsed, { baseUrl: base, colors });
      for (const img of prepared.images) {
        if (!seen.has(img.src)) {
          seen.add(img.src);
          allImages.push(img);
        }
      }
      return { blk, preparedDoc: prepared.doc };
    });
    return { items, allImages };
  });

  const blockItems = () => preparedState().items;
  const allImages = () => preparedState().allImages;

  // Map each split-layout block's local selection offset back to full-document original coordinates
  // so repeated opening phrases across separate <TextView> blocks never collide at offset 0.
  const blockStartOffsets = computed<number[]>(() =>
    computeBilingualBlockOffsets(
      blockItems().map((item) => extractDocumentPlainText(item.preparedDoc)),
      props.origPlainText?.()
    )
  );

  function makeBlockSelectionHandler(blockIdx: number): TextViewProps["onSelectionChange"] {
    return (e) => {
      const cb = props.onSelectionChange;
      if (!cb) return;
      if (e.dragging || !e.text.trim() || e.start == null) {
        cb(e);
        return;
      }
      const baseOffset = blockStartOffsets()[blockIdx] ?? 0;
      cb({ ...e, start: baseOffset + e.start });
    };
  }
  props.onRegisterBlockSelectForTest?.((idx, e) => makeBlockSelectionHandler(idx)?.(e));

  const isZhFirst = () => props.order() === "zh-first";
  const zhFont = () => {
    const fam = props.fontFamily();
    return fam && fam !== "System" ? fam : "LXGW WenKai";
  };

  const mergedTextStyles = computed<TextViewProps["styles"]>(() => {
    const base = props.textStyles() ?? {};
    const baseSize = props.fontSize();
    const zhFs = Math.max(13, Math.round(baseSize * 0.92));
    const zhLh = Math.round(zhFs * Math.min(1.75, Math.max(1.48, props.lineHeight() - 0.18)));
    return {
      ...base,
      small: {
        fontFamily: zhFont(),
        fontSize: zhFs,
        lineHeight: zhLh,
      },
    };
  });

  const useBlurSplitLayout = () =>
    props.style() === "blur" && props.mode() === "bilingual";

  const unifiedDocument = computed<TextViewDocument>(() => {
    const scheme = colorScheme();
    const pal = activeThemePalette(scheme);
    const doc = buildUnifiedBilingualDocument(blockItems(), {
      translations: props.translations(),
      mode: props.mode(),
      order: props.order(),
      style: props.style(),
      mutedColor: pal.muted,
      accentColor: pal.accentText,
      inkColor: pal.ink,
    });
    const hl = props.highlights();
    const withHl = hl.length > 0 ? applyHighlightsToDocument(doc, hl, scheme) : doc;
    const dw = props.difficultWords?.() ?? [];
    return dw.length > 0 ? applyDifficultWordsToDocument(withHl, dw, scheme) : withHl;
  });

  function toggleReveal(idx: number) {
    revealedMap.update((prev) => ({ ...prev, [idx]: !prev[idx] }));
  }

  function renderBlurChineseBlock(zh: string, idx: number) {
    if (!revealedMap()[idx]) {
      return (
        <View
          testID="bilingual-blur-reveal"
          onPress={() => toggleReveal(idx)}
          role="button"
          style={{ cursor: "pointer", alignSelf: "flex-start" }}
          class="rounded-lg bg-secondary hover:bg-accent px-3 py-1.5 active:opacity-75"
        >
          <Text class="text-[12px] text-muted-foreground">
            点击显现中文对照
          </Text>
        </View>
      );
    }

    const scheme = colorScheme();
    const pal = activeThemePalette(scheme);
    const primaryZh = isZhFirst();
    const zhDocRaw: TextViewDocument = {
      blocks: [
        buildChineseAstBlock(zh, {
          primaryZh,
          style: "subtle",
          inkColor: primaryZh ? pal.ink : pal.muted,
        }),
      ],
    };
    const hl = props.highlights();
    const zhDoc = hl.length > 0 ? applyHighlightsToDocument(zhDocRaw, hl, scheme) : zhDocRaw;

    return (
      <View class="flex-col gap-1">
        <TextView
          document={zhDoc}
          selectable
          links="open"
          contextMenu={props.contextMenu()}
          onSelectionChange={makeBlockSelectionHandler(idx)}
          onContextMenuSelect={props.onContextMenuSelect}
          styles={mergedTextStyles()}
          class="text-foreground"
        />
      </View>
    );
  }

  return (
    <View testID="bilingual-article-body" class="flex-col">
      <If
        when={useBlurSplitLayout()}
        else={
          <TextView
            testID="bilingual-unified-textview"
            document={unifiedDocument()}
            selectable
            links="open"
            contextMenu={props.contextMenu()}
            onSelectionChange={props.onSelectionChange}
            onContextMenuSelect={props.onContextMenuSelect}
            onImagePress={({ image }) =>
              openDocumentImageLightbox(allImages(), image.src, props.baseUrl?.())
            }
            styles={mergedTextStyles()}
            class="text-foreground"
          />
        }
      >
        <View class="flex-col" style={{ gap: 18 }}>
          <Each of={blockItems()}>
            {(item, index) => {
              const i = typeof index === "function" ? index() : index;
              const blk = () => item().blk;
              const zh = () => props.translations()[blk().plainText]?.trim() ?? "";
              const showZh = () => blk().translatable && Boolean(zh());
              const blockDoc = () => {
                const hl = props.highlights();
                const doc = item().preparedDoc;
                return hl.length > 0 ? applyHighlightsToDocument(doc, hl, colorScheme()) : doc;
              };

              return (
                <View class="flex-col" style={{ gap: 5 }}>
                  <If when={showZh() && isZhFirst()}>
                    {renderBlurChineseBlock(zh(), i)}
                  </If>

                  <View style={isZhFirst() && Boolean(zh()) ? { opacity: 0.72 } : undefined}>
                    <TextView
                      testID={`bilingual-blur-orig-${i}`}
                      document={blockDoc()}
                      selectable
                      links="open"
                      contextMenu={props.contextMenu()}
                      onSelectionChange={makeBlockSelectionHandler(i)}
                      onContextMenuSelect={props.onContextMenuSelect}
                      onImagePress={({ image }) =>
                        openDocumentImageLightbox(allImages(), image.src, props.baseUrl?.())
                      }
                      styles={mergedTextStyles()}
                      class="text-foreground"
                    />
                  </View>

                  <If when={showZh() && !isZhFirst()}>
                    {renderBlurChineseBlock(zh(), i)}
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}
