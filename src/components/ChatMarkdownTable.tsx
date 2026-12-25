/**
 * [INPUT]: depends on nsh (computed, signal, Text, View), TextView and its event/menu types from "nsh/base", and markdownTable (ParsedMarkdownTable, normalizeTableCellMarkdown, stripInlineMarkdownForLabel)
 * [OUTPUT]: exports ChatMarkdownTable rendering GFM Markdown tables without horizontal scrollbars — stacked vertical cards in narrow panes (< max(460, cols * 145)) and equal-flex wrapping editorial rows in wide panes
 * [POS]: Shared defensive table renderer invoked by AiArtifactMessage across Article, Media, Book, and Learning Assistant AI chat panels
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Text, View } from "nsh";
import {
  TextView,
  type TextViewContextMenuSelectEvent,
  type TextViewMenuItem,
  type TextViewSelectionEvent,
} from "nsh/base";
import {
  normalizeTableCellMarkdown,
  stripInlineMarkdownForLabel,
  type ParsedMarkdownTable,
} from "../utils/markdownTable";

export interface ChatMarkdownTableProps {
  table: () => ParsedMarkdownTable;
  styles?: Record<string, any>;
  class?: string;
  onLinkPress?: (event: { url: string }) => void;
  contextMenu?: TextViewMenuItem[];
  onContextMenuSelect?: (event: TextViewContextMenuSelectEvent) => void;
  onSelectionChange?: (event: TextViewSelectionEvent) => void;
}

export function ChatMarkdownTable(props: ChatMarkdownTableProps) {
  // Default to narrow width so narrow companion sidebars never flash a wide grid on frame 1.
  const width = signal(360);
  const compact = () => width() < Math.max(460, props.table().headers.length * 145);

  const cellStyles = computed(() => {
    const base = props.styles ?? {};
    const baseRoot = (base.root as Record<string, unknown> | undefined) ?? {};
    const baseQuote = (base.blockquote as Record<string, unknown> | undefined) ?? {};
    return {
      ...base,
      root: {
        ...baseRoot,
      },
      paragraph: {
        marginTop: 0,
        marginBottom: 0,
      },
      list: {
        marginTop: 2,
        marginBottom: 2,
      },
      listItem: {
        marginBottom: 2,
      },
      blockquote: {
        ...baseQuote,
        borderLeftWidth: 0,
        borderStartWidth: 0,
        borderRadius: 8,
        paddingHorizontal: 8,
        paddingVertical: 4,
      },
    };
  });

  const primaryLabel = () => stripInlineMarkdownForLabel(props.table().headers[0] ?? "");

  return (
    <View
      onLayout={(e) => {
        const w = Math.floor(e.bounds.size.width);
        if (w > 120) width.set(w);
      }}
      class="w-full min-w-0 my-1"
    >
      <If
        when={!compact()}
        else={
          /* Narrow sidebar (< max(460, cols * 145)): stacked vertical cards, zero horizontal scroll */
          <View testID="chat-md-table-compact" class="w-full min-w-0 gap-2">
            <Each of={props.table().rows} key="index">
              {(row) => (
                <View class="w-full min-w-0 rounded-xl border border-border/70 bg-card/75 px-3 py-2.5 gap-2">
                  <View class="w-full min-w-0 gap-0.5">
                    <If when={Boolean(primaryLabel())}>
                      <Text class="text-[11px] font-medium text-muted-foreground">
                        {primaryLabel()}
                      </Text>
                    </If>
                    <TextView
                      markdown={normalizeTableCellMarkdown(row()[0] ?? "") || "—"}
                      selectable
                      options={{ preserveLineBreaks: true }}
                      onLinkPress={props.onLinkPress}
                      contextMenu={props.contextMenu}
                      onContextMenuSelect={props.onContextMenuSelect}
                      onSelectionChange={props.onSelectionChange}
                      styles={cellStyles()}
                      class={props.class ?? "text-foreground"}
                    />
                  </View>

                  <If when={props.table().headers.length > 1}>
                    <View class="w-full min-w-0 gap-1.5">
                      <Each of={props.table().headers.slice(1)} key="index">
                        {(header, offsetIdx) => {
                          const colIdx = () => offsetIdx() + 1;
                          const label = () => stripInlineMarkdownForLabel(header());
                          const body = () =>
                            normalizeTableCellMarkdown(row()[colIdx()] ?? "") || "—";
                          return (
                            <View class="w-full min-w-0 rounded-lg bg-secondary/40 px-2.5 py-2 gap-1">
                              <If when={Boolean(label())}>
                                <Text class="text-[11px] font-medium text-muted-foreground">
                                  {label()}
                                </Text>
                              </If>
                              <TextView
                                markdown={body()}
                                selectable
                                options={{ preserveLineBreaks: true }}
                                onLinkPress={props.onLinkPress}
                                contextMenu={props.contextMenu}
                                onContextMenuSelect={props.onContextMenuSelect}
                                onSelectionChange={props.onSelectionChange}
                                styles={cellStyles()}
                                class={props.class ?? "text-foreground/90"}
                              />
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </If>
                </View>
              )}
            </Each>
          </View>
        }
      >
        {/* Wide pane: editorial horizontal-rule wrapping grid, zero horizontal scroll */}
        <View
          testID="chat-md-table-grid"
          class="w-full min-w-0 rounded-xl border border-border/75 bg-card/60 overflow-hidden"
        >
          <View class="w-full flex-row items-start gap-3 px-3 py-2 bg-secondary/45 border-b border-border/75">
            <Each of={props.table().headers} key="index">
              {(header) => (
                <View class="flex-1 min-w-0">
                  <Text class="text-[11.5px] font-semibold text-muted-foreground">
                    {stripInlineMarkdownForLabel(header())}
                  </Text>
                </View>
              )}
            </Each>
          </View>
          <Each of={props.table().rows} key="index">
            {(row, rIdx) => (
              <View
                class={
                  rIdx() > 0
                    ? "w-full flex-row items-start gap-3 px-3 py-2.5 border-t border-border/50"
                    : "w-full flex-row items-start gap-3 px-3 py-2.5"
                }
              >
                <Each of={props.table().headers} key="index">
                  {(_, cIdx) => (
                    <View class="flex-1 min-w-0">
                      <TextView
                        markdown={normalizeTableCellMarkdown(row()[cIdx()] ?? "") || "—"}
                        selectable
                        options={{ preserveLineBreaks: true }}
                        onLinkPress={props.onLinkPress}
                        contextMenu={props.contextMenu}
                        onContextMenuSelect={props.onContextMenuSelect}
                        onSelectionChange={props.onSelectionChange}
                        styles={cellStyles()}
                        class={props.class ?? "text-foreground/90"}
                      />
                    </View>
                  )}
                </Each>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}
