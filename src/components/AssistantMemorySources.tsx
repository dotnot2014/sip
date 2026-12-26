/**
 * [INPUT]: 已保存回答的上下文回执。当前目录只解析仍存在的原消息。
 * [OUTPUT]: 展开来源，回到具体问答或打开现有偏好弹窗。
 * [POS]: 来源与保存提示分开。旧回答缺少回执时不反推来源。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Text, View } from "nsh";
import { assistantMemoryTarget, assistantMemoryModalOpen, assistantMessages, assistantSessions, assistantSessionId } from "../store/assistant";
import type { AssistantMemorySource } from "../types";
import { t } from "../utils/i18n";
import { ChevronDown, ChevronRight, Ico } from "./Icons";

export function AssistantMemorySources(props: {
  onLink: (url: string, title?: string) => unknown;
  id: string; sources: AssistantMemorySource[]; select?: (target: string, messageId?: string) => Promise<void>;
}) {
  const expanded = signal(false);
  const label = () => props.sources.length ? t("recall.sources", { count: props.sources.length }) : t("recall.none");
  const editable = (s: AssistantMemorySource) => ["memory", "profile", "rules"].includes(s.kind);
  function origin(s: AssistantMemorySource) {
    if (s.sessionId) return assistantSessions().others.find(row => row.id === s.sessionId)?.title;
    if (s.messageId) return assistantMessages().find(m => m.id === s.messageId && m.createdAt === s.at)?.content;
    return undefined;
  }
  function open(s: AssistantMemorySource) {
    if (editable(s)) {
      assistantMemoryTarget.set(s);
      assistantMemoryModalOpen.set(true);
    } else if (origin(s)) void props.select?.(s.sessionId || assistantSessionId(), s.messageId);
  }
  return <View class="w-full min-w-0 gap-1">
    <View role="button" testID={"memory-sources-" + props.id} accessibilityLabel={label()}
      class="self-start flex-row items-center gap-1 py-1" style={{ cursor: props.sources.length ? "pointer" : "default" }}
      onPress={() => props.sources.length && expanded.set(!expanded())}>
      <If when={!!props.sources.length}><Ico icon={expanded() ? ChevronDown : ChevronRight} size={12} class="text-muted-foreground" /></If>
      <Text class="text-[11.5px] text-muted-foreground">{label()}</Text>
    </View>
    <If when={expanded()}>
      <View class="w-full min-w-0 border-l border-border pl-3 gap-1">
        <Text class="text-[11px] leading-[17px] text-muted-foreground">{t("recall.context")}</Text>
        <Each of={props.sources}>{source =>
          <View class="w-full min-w-0">
          <View testID={"memory-source-" + props.id + "-" + source().kind}
            class="w-full min-w-0 flex-row items-center gap-1 rounded-md py-1"
            style={{ cursor: editable(source()) || origin(source()) ? "pointer" : "default" }}
            onPress={() => open(source())}>
            <View class="flex-1 min-w-0">
              <Text class="text-[12px] text-foreground">{t(`recall.${source().kind}`)}{source().at ? "  ·  " + new Date(source().at!).toLocaleDateString() : ""}</Text>
              <If when={!!source().messageId}>
                <Text class="text-[11px] text-muted-foreground line-clamp-1">{origin(source()) || t("recall.unavailable")}</Text>
              </If>
            </View>
            <If when={editable(source()) || !!origin(source())}>
              <Ico icon={ChevronRight} size={13} class="text-muted-foreground" />
            </If>
          </View>
          <Each of={source().links ?? []}>{link =>
            <View role="button" class="py-1 rounded-md hover:bg-accent" style={{ cursor: "pointer" }}
              onPress={() => void props.onLink(link()[1], link()[0])}>
              <Text class="text-[12px] text-primary line-clamp-1">{link()[0]}</Text>
            </View>
          }</Each>
          </View>
        }</Each>
      </View>
    </If>
  </View>;
}
