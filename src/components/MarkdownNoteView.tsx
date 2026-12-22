/**
 * [INPUT]: Markdown note string, optional typography getters, tokens (activeThemePalette, SIP_ACCENT), noteMarkdown (normalizeNoteMarkdown), fonts (resolveFontFamily), appStore (companionPrefs), and nsh TextView.
 * [OUTPUT]: exports MarkdownNoteView reusable multi-line Markdown renderer for highlight and annotation notes.
 * [POS]: Shared note renderer used by BookReaderInspector, ArticleReader, HighlightsView, and ShelfQuote.
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { colorScheme, computed, openUrl } from "nsh";
import { TextView } from "nsh/base";
import { companionPrefs } from "../store/appStore";
import { resolveFontFamily } from "../utils/fonts";
import { normalizeNoteMarkdown } from "../utils/noteMarkdown";
import { activeThemePalette, SIP_ACCENT } from "../utils/tokens";

export interface MarkdownNoteViewProps {
  markdown: () => string;
  fontSize?: () => number;
  lineHeight?: () => number;
  fontFamily?: () => string;
  letterSpacing?: () => number;
  selectable?: boolean;
  class?: string;
}

export function MarkdownNoteView(props: MarkdownNoteViewProps) {
  const renderedMarkdown = computed(() => normalizeNoteMarkdown(props.markdown()));

  const styles = computed(() => {
    const scheme = colorScheme();
    const pal = activeThemePalette(scheme);
    const fs = props.fontSize ? props.fontSize() : 13;
    const lh = props.lineHeight ? props.lineHeight() : Math.round(fs * 1.68);
    const ff = props.fontFamily ? props.fontFamily() : resolveFontFamily(companionPrefs().chatFont);
    const ls = props.letterSpacing ? props.letterSpacing() : 0.15;

    return {
      root: {
        fontSize: fs,
        lineHeight: lh,
        fontFamily: ff,
        letterSpacing: ls,
      },
      paragraph: {
        marginBottom: 8,
      },
      heading: {
        fontFamily: ff,
        marginTop: 10,
        marginBottom: 5,
      },
      heading1: { fontSize: Math.round(fs * 1.2), lineHeight: Math.round(fs * 1.58) },
      heading2: { fontSize: Math.round(fs * 1.12), lineHeight: Math.round(fs * 1.5) },
      heading3: { fontSize: Math.round(fs * 1.05), lineHeight: Math.round(fs * 1.44) },
      list: {
        marginTop: 4,
        marginBottom: 8,
      },
      listItem: {
        marginBottom: 5,
      },
      blockquote: {
        borderLeftWidth: 0,
        borderWidth: 0,
        backgroundColor: pal.list,
        borderRadius: 8,
        paddingLeft: 10,
        paddingRight: 10,
        paddingTop: 6,
        paddingBottom: 6,
        marginTop: 4,
        marginBottom: 8,
      },
      link: {
        color: SIP_ACCENT.link(scheme),
      },
      code: {
        backgroundColor: pal.card,
        paddingHorizontal: 4,
        paddingVertical: 1,
        borderRadius: 4,
      },
      codeBlock: {
        backgroundColor: pal.list,
        borderWidth: 1,
        borderColor: pal.border,
        borderRadius: 8,
        padding: 10,
        marginTop: 4,
        marginBottom: 8,
      },
      rule: {
        borderTopColor: pal.border,
        marginTop: 10,
        marginBottom: 10,
      },
    };
  });

  return (
    <TextView
      markdown={renderedMarkdown()}
      options={{ preserveLineBreaks: true }}
      selectable={props.selectable ?? false}
      styles={styles()}
      onLinkPress={(e) => {
        if (e.url && /^https?:\/\//i.test(e.url)) {
          void openUrl(e.url);
        }
      }}
      class={props.class ?? "text-foreground/90"}
    />
  );
}
