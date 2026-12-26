/**
 * [INPUT]: assistantSessions 提供本机历史标题。学习助理页面决定能否切换。
 * [OUTPUT]: 展示摘要。按语义查询历史问答。丢弃迟到的搜索结果。AssistantSessionsMenu 提供新对话和按最近更新时间排序的入口。
 * [POS]: 顶栏仅呈现会话目录。选择后才加载历史消息。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import type { AssistantSessionHit } from "../types";
import { cleanup, Scroll, Text, View, signal } from "nsh";
import { assistantSessions } from "../store/assistant";
import { t } from "../utils/i18n";
import { History, Ico, Plus } from "./Icons";
import { popupAnchor, Popup } from "./Popup";
import { SipTooltip } from "./SipTooltip";

export function AssistantSessionsMenu(props: { compact: () => boolean; select: (target: string, messageId?: string) => Promise<void> }) {
  const open = signal(false);
  const anchor = popupAnchor();
  const rows = () => assistantSessions().others;
  const query = signal("");
  const pending = signal(false);
  const failed = signal(false);
  const hits = signal<AssistantSessionHit[]>([]);
  const searching = () => query().trim().length >= 2;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;
  function cancel() {
    ++revision;
    if (timer !== undefined) clearTimeout(timer);
  }
  cleanup(cancel);
  function search(value: string) {
    cancel();
    query.set(value);
    hits.set([]);
    failed.set(false);
    pending.set(searching());
    if (!searching()) return;
    const at = revision;
    timer = setTimeout(async () => {
      try {
        const results = await sipApi.searchAssistantSessions(value.trim());
        if (at === revision) hits.set(results);
      } catch {
        if (at === revision) failed.set(true);
      } finally {
        if (at === revision) pending.set(false);
      }
    }, 240);
  }
  function close() {
    open.set(false);
    search("");
  }
  function select(target: string, messageId?: string) {
    close();
    void props.select(target, messageId);
  }
  return (
    <View class="flex-row items-center gap-1">
      <View testID="assistant-new-chat" role="button" accessibilityLabel={t("assistant.newChat")}
        tooltip={<SipTooltip label={() => t("assistant.newChat")} />}
        class="h-7 rounded-md px-1.5 flex-row items-center gap-1 hover:bg-accent active:opacity-75"
        style={{ cursor: "pointer" }} onPress={() => select("")}>
        <Ico icon={Plus} size={16} class="text-muted-foreground" />
        <If when={!props.compact()}>
          <Text class="text-[12px] text-foreground">{t("assistant.newChat")}</Text>
        </If>
      </View>
      <View ref={anchor.ref} testID="assistant-chat-history" role="button"
        accessibilityLabel={t("assistant.chatHistory")} accessibilityState={{ selected: open() }}
        tooltip={<SipTooltip label={() => t("assistant.chatHistory")} disabled={open} />}
        class="h-7 w-7 items-center justify-center rounded-md hover:bg-accent active:opacity-75"
        style={{ cursor: "pointer" }} onPress={() => open() ? close() : open.set(true)}>
        <Ico icon={History} size={15} class="text-muted-foreground" />
      </View>
      <If when={open()}>
        <Popup anchor={anchor} close={close}>
          <View class="rounded-xl border border-border bg-card p-2 shadow-lg" style={{ width: props.compact() ? 284 : 342 }}>
            <Text class="text-[12px] font-semibold text-foreground px-2 py-1.5">{t("assistant.chatHistory")}</Text>
            <Input testID="assistant-history-search" value={query()} placeholder={t("recall.search")}
              class="h-8 mx-1 px-2 mb-1 text-[12px] text-foreground rounded-md border border-border bg-background"
              onChange={e => search(e.value)} />
            <If when={searching()} else={
              <If when={rows().length > 0} else={
                <Text class="text-[12px] text-muted-foreground p-2">{t("assistant.noHistory")}</Text>
              }>
                <Scroll style={{ height: Math.min(304, rows().length * 84) }}>
                  <Each of={rows()}>{row =>
                    <View testID={"assistant-session-" + row().id} role="button" accessibilityLabel={row().title}
                      onPress={() => select(row().id)} style={{ height: 84, cursor: "pointer" }}
                      class="justify-center px-2 gap-1 rounded-md hover:bg-accent active:opacity-75">
                      <View class="flex-row items-center gap-2">
                        <Text class="flex-1 min-w-0 text-[13px] font-medium text-foreground line-clamp-1">{row().title}</Text>
                        <Text class="text-[10.5px] text-muted-foreground">{new Date(row().updated).toLocaleDateString()}</Text>
                      </View>
                      <If when={!!row().summary}>
                        <Text class="text-[12px] leading-[17px] text-muted-foreground line-clamp-2">{row().summary}</Text>
                      </If>
                    </View>
                  }</Each>
                </Scroll>
              </If>
            }>
              <If when={hits().length > 0} else={
                <Text class="text-[12px] text-muted-foreground p-2">{pending() ? t("recall.searching") : failed() ? t("recall.failed") : t("recall.noResults")}</Text>
              }>
                <Scroll style={{ height: Math.min(304, hits().length * 94) }}>
                  <Each of={hits()}>{hit =>
                    <View role="button" testID={"assistant-hit-" + hit().messageId} accessibilityLabel={hit().question}
                      class="justify-center gap-1 px-2 rounded-md hover:bg-accent active:opacity-75"
                      style={{ height: 94, cursor: "pointer" }} onPress={() => select(hit().sessionId, hit().messageId)}>
                      <Text class="text-[11px] text-muted-foreground">{new Date(hit().at).toLocaleString()}</Text>
                      <Text class="text-[13px] font-medium text-foreground line-clamp-1">{hit().question}</Text>
                      <Text class="text-[12px] leading-[17px] text-muted-foreground line-clamp-2">{hit().reply}</Text>
                    </View>
                  }</Each>
                </Scroll>
              </If>
            </If>
          </View>
        </Popup>
      </If>
    </View>
  );
}
