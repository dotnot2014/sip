/**
 * [INPUT]: 本地划线或社区热门句、书籍出处、书摘排版、MarkdownNoteView 与 NSH 剪贴板。
 * [OUTPUT]: ShelfQuote 提供原文复制、带出处复制、海报、多行 Markdown 想法渲染和收入金句库。
 * [POS]: 书摘栏和漫步页共用。保留原句与想法的边界，海报交给 PosterModal。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, computed, signal, Text, View } from "nsh";
import type { HighlightItem, WeReadPopularItem } from "../types";
import { notify, openPosterForQuote, saveHighlight } from "../store/appStore";
import { resolveFontFamily } from "../utils/fonts";
import { parseHighlightColor, stripHighlightColorTag } from "../utils/textHighlights";
import type { ReadingPrefs } from "./ReadingType";
import { shelfId, type ShelfBook } from "./ShelfGrid";
import { Copy, ImageIcon, Plus } from "./Icons";
import { SipButton } from "./SipButton";
import { MarkdownNoteView } from "./MarkdownNoteView";

export function ShelfQuote(p: {
  book: ShelfBook;
  item: HighlightItem | WeReadPopularItem;
  prefs: ReadingPrefs;
  index: number;
  standalone?: boolean;
  collected?: boolean;
  onSaved?: (h: HighlightItem) => void;
}) {
  const saving = signal(false);
  const data = computed(() => {
    const i = p.item;
    if ("markText" in i)
      return {
        text: i.markText.trim(),
        label: i.chapterTitle,
        count: i.totalCount,
        translation: "",
        note: "",
        color: "",
      };
    const note = stripHighlightColorTag(i.note || "");
    const text = i.quoteOrig.trim() || i.quoteZh?.trim() || note;
    return {
      text,
      label: i.timeLabel,
      count: null,
      translation: i.quoteZh && i.quoteZh !== text ? i.quoteZh : "",
      note: note !== text ? note : "",
      color: parseHighlightColor(i.color, i.note || "").dot,
    };
  });
  const link = () => {
    const b = p.book;
    return "bookId" in b ? b.readerLink || b.deepLink || "" : "";
  };
  const textStyle = () => ({
    fontFamily: resolveFontFamily(p.prefs.fontFamily),
    fontSize: p.prefs.fontSize,
    lineHeight: Math.round(p.prefs.lineHeight * p.prefs.fontSize),
    letterSpacing: p.prefs.articleLetterSpacing,
  });
  async function copy(cite = false) {
    const text = data().text;
    const b = p.book;
    if (!text) return;
    try {
      const status = await Clipboard.write({
        text: cite ? `${text}\n——《${b.title}》${b.author ? " · " + b.author : ""}` : text,
      });
      if (status === "failed") throw new Error();
      notify(cite ? "已复制书摘与出处" : "已复制原文");
    } catch {
      notify("无法写入剪贴板", "error");
    }
  }
  function poster() {
    const d = data();
    openPosterForQuote({
      quoteOrig: d.text,
      quoteZh: d.translation,
      showTitle: p.book.author || "读书笔记",
      episodeTitle: p.book.title,
      // 现有二维码附带播客收听文案，书摘只印书目出处。
      timeLabel: d.label || "",
      shareUrl: "",
    });
  }
  async function save() {
    if (saving() || p.collected) return;
    const b = p.book,
      d = data(),
      done = p.onSaved;
    saving.set(true);
    try {
      const h = await saveHighlight({
        sourceKind: "weread",
        sourceId: shelfId(b),
        sourceTitle: b.title,
        sourceAuthor: b.author || "微信读书",
        sourceUrl: link(),
        quoteOrig: d.text,
        color: "amber",
        note: `微信读书热门划线（${d.count}人）`,
        timeLabel: d.label || "微信读书热门划线",
      });
      if (h) done?.(h);
    } finally {
      saving.set(false);
    }
  }
  return (
    <View
      class={p.standalone ? "gap-4" : "border-b border-border gap-2"}
      style={{ paddingVertical: Math.round(15 * p.prefs.articleParaSpacing) }}
    >
      <If
        when={p.standalone}
        else={
          <View class="flex-row items-center gap-1.5">
            <If when={data().color}>
              <View class="w-2 h-2 rounded-full" style={{ backgroundColor: data().color }} />
            </If>
            <Text class="text-[11px] text-muted-foreground line-clamp-1 flex-1">
              {data().label || p.book.title}
            </Text>
            <If when={data().count !== null}>
              <Text class="text-[11px] font-medium text-sip-accent tabular-nums">
                {String(data().count).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} 人划线
              </Text>
            </If>
          </View>
        }
      >
        <Text class="text-[14px] font-medium text-sip-accent tabular-nums">
          {data().count === null
            ? "我的书摘"
            : `热门划线　·　${String(data().count).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} 人划线`}
        </Text>
      </If>
      <View
        testID={`quote-copy-${p.index}`}
        role="button"
        accessibilityLabel="复制书摘原文"
        onPress={() => void copy()}
        style={{ cursor: "pointer" }}
        class="rounded-md px-0.5 -mx-0.5 hover:bg-accent/55 active:opacity-75"
      >
        <Text class="text-foreground" style={textStyle()}>
          {data().text}
        </Text>
      </View>
      <If when={p.standalone}>
        <Text class="text-[14px] leading-[23px] text-muted-foreground">
          《{p.book.title}》{p.book.author ? "　" + p.book.author : ""}
          {data().label ? "　·　" + data().label : ""}
        </Text>
      </If>
      <If when={data().note}>
        <View class="rounded-lg bg-muted/55 border border-border/60 px-3 py-2">
          <MarkdownNoteView
            markdown={() => data().note}
            selectable
            fontSize={() => Math.max(13, p.prefs.fontSize - 1)}
            lineHeight={() => Math.round(Math.max(13, p.prefs.fontSize - 1) * p.prefs.lineHeight)}
            fontFamily={() => resolveFontFamily(p.prefs.fontFamily)}
            letterSpacing={() => p.prefs.articleLetterSpacing}
          />
        </View>
      </If>
      <View class="flex-row items-center justify-end flex-wrap">
        <SipButton label="复制含出处" icon={Copy} variant="ghost" size="xs" onPress={() => copy(true)} />
        <SipButton
          testID={`quote-poster-${p.index}`}
          label="海报"
          icon={ImageIcon}
          variant="ghost"
          size="xs"
          onPress={poster}
        />
        <If when={data().count !== null}>
          <SipButton
            label="收入金句库"
            icon={Plus}
            variant="ghost"
            size="xs"
            loading={saving}
            done={() => !!p.collected}
            doneLabel="已收入"
            onPress={save}
          />
        </If>
      </View>
    </View>
  );
}
