/**
 * [INPUT]: 偏好弹窗持有唯一的 Markdown 草稿与保存状态。
 * [OUTPUT]: 逐行纠正或移除长期记忆。标题和列表前缀保留原样。
 * [POS]: 所有编辑都走弹窗的版本检查。取消弹窗即撤销本次改动。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { t } from "../utils/i18n";
import { SipButton } from "./SipButton";

function entries(markdown: string, editing: number | null) {
  let section = "";
  let fence = "";
  const rows: { line: number; section: string; prefix: string; text: string }[] = [];
  markdown.split(/\r?\n/).forEach((raw, line) => {
    const value = raw.trim();
    if (editing === line && (!value || /^[-*+]$/.test(value))) {
      rows.push({ line, section, prefix: raw, text: "" });
      return;
    }
    const mark = value.match(/^(`{3,}|~{3,})/)?.[1];
    if (mark) { fence = mark === fence ? "" : fence || mark; return; }
    if (!value || fence || value.startsWith("<!--") || /^[-*_]{3,}$/.test(value)) return;
    if (/^#+\s/.test(value)) { section = value.replace(/^#+\s+/, ""); return; }
    const prefix = raw.match(/^\s*(?:(?:[*+-]|\d+\.)\s+)?/)?.[0] ?? "";
    rows.push({ line, section, prefix, text: raw.slice(prefix.length) });
  });
  return rows;
}

export function AssistantMemoryEntries(props: {
  markdown: () => string; update: (next: string) => void; readonly: () => boolean;
}) {
  const editing = signal<number | null>(null);
  const rows = () => entries(props.markdown(), editing());
  function change(line: number, text?: string) {
    const md = props.markdown();
    const lines = md.split(/\r?\n/);
    if (text === undefined) {
      editing.set(null);
      lines.splice(line, 1);
    } else lines[line] = text;
    props.update(lines.join(md.includes("\r\n") ? "\r\n" : "\n"));
  }
  return <View class="w-full min-w-0 gap-2 border-t border-border pt-3">
    <Text class="text-[13px] font-medium text-foreground">{t("recall.memory")}</Text>
    <Text class="text-[12px] text-muted-foreground">{t("recall.editHint")}</Text>
    <Each of={rows()} key="index">{row =>
      <View class="w-full min-w-0 gap-1 bg-secondary rounded-lg px-2.5 py-2">
        <View class="flex-row items-center gap-1">
          <Text class="flex-1 min-w-0 text-[11px] line-clamp-1 text-muted-foreground">{row().section || t("recall.memory")}</Text>
          <SipButton testID={"memory-edit-" + row().line} size="sm" variant="ghost" disabled={props.readonly}
            label={editing() === row().line ? t("recall.done") : t("recall.edit")}
            onPress={() => editing.set(editing() === row().line ? null : row().line)} />
          <SipButton testID={"memory-remove-" + row().line} size="sm" variant="ghost" disabled={props.readonly}
            label={t("recall.remove")} onPress={() => change(row().line)} />
        </View>
        <If when={editing() === row().line} else={
          <Text class="text-[13px] leading-[19px] text-foreground">{row().text}</Text>
        }>
          <Input testID="memory-entry-input" value={row().text} readonly={props.readonly()}
            class="w-full min-w-0 h-8 rounded-md bg-background border border-border px-2 text-[13px] text-foreground"
            onChange={e => change(row().line, row().prefix + e.value)} />
        </If>
      </View>
    }</Each>
  </View>;
}
