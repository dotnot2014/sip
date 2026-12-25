/**
 * [INPUT]: HighlightsView 提供当前摘录、无颜色标记的批注与出处跳转。assistant 按划线编号出题。
 * [OUTPUT]: HighlightActions 区分整篇笔记和划线。在窄卡片里保留练习文案，次要操作收成图标。
 * [POS]: 知识本的单条操作栏。列表负责筛选，卡片按最新编号和批注执行每次点击。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, signal, View } from "nsh";
import { deleteHighlightById, notify, openPosterForQuote } from "../store/appStore";
import { practiceSavedHighlight } from "../store/assistant";
import type { HighlightItem } from "../types";
import { t } from "../utils/i18n";
import { HighlightDeleteAction } from "./HighlightManageControls";
import { Copy, ExternalLink, GraduationCap, ImageIcon, Trash2 } from "./Icons";
import { SipButton } from "./SipButton";

export function HighlightActions(props: {
  item: () => HighlightItem;
  note: () => string;
  isDocument: () => boolean;
  onOpen: (item: HighlightItem) => Promise<void>;
}) {
  const h = props.item;
  const compact = signal(false);
  const loading = signal(false);
  const article = () => h().sourceKind === "article" || h().sourceKind === "obsidian";
  const canOpen = () => Boolean(h().sourceUrl || (h().sourceId && (article() || h().sourceKind === "media")));
  const sourceLabel = () => {
    if (h().sourceKind === "media" && h().sourceId) return t("highlights.backToEpisode");
    if (h().sourceUrl.startsWith("sip://book/")) return t("highlights.backToBook");
    return props.isDocument() || (article() && h().sourceId) ? t("highlights.backToArticle") : t("highlights.viewSource");
  };

  async function practice() {
    if (loading()) return;
    loading.set(true);
    try {
      await practiceSavedHighlight(h().id);
    } finally {
      loading.set(false);
    }
  }

  function copy() {
    const note = props.note();
    const lines = props.isDocument()
      ? [h().sourceTitle ? `## ${h().sourceTitle}` : "", note || h().note]
      : [h().quoteOrig, h().quoteZh, note ? `—— ${note}` : ""];
    void Clipboard.write({ text: lines.filter(Boolean).join(props.isDocument() ? "\n\n" : "\n") });
    notify(t("highlights.noteCopied"));
  }

  function poster() {
    const item = h();
    openPosterForQuote({
      quoteOrig: item.quoteOrig, quoteZh: item.quoteZh, showTitle: item.sourceAuthor || "Sip · 细品",
      episodeTitle: item.sourceTitle, timeLabel: item.timeLabel, shareUrl: item.sourceUrl,
    });
  }

  return (
    <View class="flex-row items-center justify-between gap-1 pt-2 border-t border-border/45"
      onLayout={event => compact.set(event.bounds.size.width < 464)}>
      <View class="flex-1 min-w-0 flex-row items-center flex-wrap gap-1">
        <If when={!props.isDocument() && Boolean(h().quoteOrig.trim())}>
          <SipButton testID={"quote-practice-" + h().id} size="xs" variant="ghost" icon={GraduationCap}
            label={() => t("highlights.quizMe")} loading={loading} onPress={practice} />
        </If>
        <If when={!props.isDocument()}>
          <SipButton testID={"quote-poster-" + h().id} size="xs" variant="ghost" icon={ImageIcon}
            label={() => compact() ? "" : t("highlights.makePoster")} accessibilityLabel={() => t("highlights.makePoster")}
            tooltip={() => compact() ? t("highlights.makePoster") : ""} onPress={poster} />
        </If>
        <SipButton testID={"quote-copy-" + h().id} size="xs" variant="ghost" icon={Copy}
          label={() => compact() ? "" : t("highlights.copy")} accessibilityLabel={() => t("highlights.copy")}
          tooltip={() => compact() ? t("highlights.copy") : ""} onPress={copy} />
        <If when={canOpen()}>
          <SipButton testID={"quote-source-" + h().id} size="xs" variant="ghost" icon={ExternalLink}
            label={() => compact() ? "" : sourceLabel()} accessibilityLabel={sourceLabel}
            tooltip={() => compact() ? sourceLabel() : ""} onPress={() => props.onOpen(h())} />
        </If>
      </View>
      <If
        when={props.isDocument()}
        else={
          <If when={h().sourceKind !== "weread"}>
            <HighlightDeleteAction
              highlight={h}
              iconSize={13}
              buttonClass="p-1.5 rounded-md opacity-55 hover:opacity-100 hover:bg-destructive/10 active:opacity-75"
              testIDPrefix={`kv-hl-del-${h().id}`}
            />
          </If>
        }
      >
        <SipButton testID={"quote-delete-" + h().id} size="xs" variant="ghost" icon={Trash2} label=""
          tooltip={() => t("highlights.deleteNote")} accessibilityLabel={() => t("highlights.deleteNote")}
          onPress={() => deleteHighlightById(h().id)} />
      </If>
    </View>
  );
}
