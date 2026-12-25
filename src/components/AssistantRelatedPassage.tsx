/**
 * [INPUT]: 反馈卡提供文章、原句和所属卡片。Sip API 返回另一篇原文及共同话题。passageStudy 构建出处。
 * [OUTPUT]: 归属匹配时展示续读原句和对读问题。卡片用短问题，提问时带话题。将两处原句按阅读顺序交给对话。换卡或撤销后忽略迟到回执。
 * [POS]: 今日建议和对话推荐共用入口。导航由学习助理页面执行。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import type { AssistantPickCard, AssistantStudy } from "../types";
import { passageStudy } from "../utils/assistantNextStep";
import { t } from "../utils/i18n";
import { SipButton } from "./SipButton";

export function createAssistantRelatedPassageSession() {
  // 偏好按内容编号生效。字符串保留喜欢的那句话，null 表示少推。
  const choices = signal(new Map<string, string | null>());
  const saving = signal(new Set<string>());
  const result = signal<{ key: string; owner: string; pick: AssistantPickCard } | null>(null);
  let pending: { key: string; request: symbol } | undefined;

  function clear(key: string) {
    if (pending?.key === key) pending = undefined;
    result.update(value => value?.key === key || (value && "article:" + value.pick.id === key) ? null : value);
  }

  async function save(key: string, choice: string | null, write: () => Promise<boolean>) {
    if (saving().has(key)) return false;
    saving.update(last => new Set(last).add(key));
    try {
      if (!await write()) return false;
      clear(key);
      choices.update(last => new Map(last).set(key, choice));
      return true;
    } finally {
      saving.update(last => {
        const next = new Set(last);
        next.delete(key);
        return next;
      });
    }
  }

  function reset() {
    pending = undefined;
    choices.set(new Map());
    result.set(null);
  }

  return {
    clear, save, reset, result,
    saving: (key: string) => saving().has(key),
    liked: (key: string, quote?: string | null) => choices().get(key) === (quote?.trim() || ""),
    hidden: (key: string) => choices().get(key) === null,
    begin: (key: string) => (pending = { key, request: Symbol() }).request,
    active: (request: symbol) => pending?.request === request,
    end: (request?: symbol) => { if (pending?.request === request) pending = undefined; },
  };
}

export type AssistantRelatedPassageSession = ReturnType<typeof createAssistantRelatedPassageSession>;

export function createAssistantRelatedPassage(session: AssistantRelatedPassageSession) {
  let lastRequest: symbol | undefined;
  let mounted = true;
  cleanup(() => {
    mounted = false;
    session.end(lastRequest);
  });

  // 反馈已写入。只在原卡仍可见时补充一条来自另一篇未读文章的原句。
  async function load(key: string, owner: string, id: string, quote: string, isCurrent: () => boolean, onEmpty: () => void) {
    if (!mounted || !isCurrent()) return;
    const request = lastRequest = session.begin(key);
    const current = () => mounted && session.active(request) && session.liked(key, quote) && isCurrent();
    try {
      const { pick } = await sipApi.getAssistantRelatedPassage(id, quote);
      if (!current()) return;
      if (pick?.kind === "article" && !pick.isExternal && pick.id?.trim() && pick.id !== id
          && !session.hidden("article:" + pick.id) && pick.reasonSubject?.trim() && pick.startQuote?.trim()) {
        session.result.set({ key, owner, pick });
      } else onEmpty();
    } catch {
      if (current()) onEmpty();
    } finally {
      session.end(request);
    }
  }

  function get(key: string, owner: string) {
    const result = session.result();
    return result?.key === key && result.owner === owner ? result.pick : undefined;
  }

  return { load, get };
}

export function AssistantRelatedPassage(props: {
  pick: () => AssistantPickCard | undefined;
  original: () => ReturnType<typeof passageStudy>;
  testID: () => string;
  onOpen: (pick: AssistantPickCard) => unknown;
  onDiscuss: (question: string, study: Extract<AssistantStudy, { kind: "pair" }>) => unknown;
  discussionBusy: () => boolean;
}) {
  const topic = () => props.pick()?.reasonSubject?.trim() ?? "";
  const label = () => t("assistant.relatedPassage", { topic: topic() });
  const question = () => t("assistant.relatedPassageQuestion", { topic: topic() });
  const pair = computed(() => {
    const first = props.original();
    const pick = props.pick();
    if (!first || !pick || pick.kind !== "article" || pick.isExternal || !topic()) return null;
    const second = passageStudy(pick.id, pick);
    if (!second || first.id === second.id || first.quote === second.quote) return null;
    const { kind: _firstKind, ...origin } = first;
    const { kind: _secondKind, ...related } = second;
    return { kind: "pair" as const, first: origin, second: related };
  });
  const source = () => {
    const pick = props.pick();
    const title = pick?.titleZh?.trim() || pick?.title?.trim();
    const sourceName = pick?.sourceName?.trim();
    return (sourceName === title ? [title] : [title, sourceName]).filter(Boolean).join(" · ");
  };
  return (
    <If when={Boolean(props.pick())}>
      <View class="self-stretch min-w-0 gap-2 border-t border-border/60 pt-2">
        <View testID={props.testID()} role="button" style={{ cursor: "pointer" }}
          accessibilityLabel={[label(), props.pick()?.startQuote, source()].filter(Boolean).join(" · ")}
          class="self-stretch min-w-0 gap-0.5 active:opacity-75"
          onPress={() => {
            const pick = props.pick();
            if (pick) void props.onOpen(pick);
          }}>
          <Text class="text-[11.5px] leading-[17px] font-medium text-sip-accent">{label()} →</Text>
          <Text class="text-[12.5px] leading-[19px] text-foreground">{props.pick()?.startQuote}</Text>
          <If when={Boolean(source())}>
            <Text class="text-[11px] leading-[16px] text-muted-foreground">{source()}</Text>
          </If>
        </View>
        <If when={Boolean(pair())}>
          <View class="flex-row items-center gap-2">
            <Text class="flex-1 min-w-0 text-[12px] leading-[18px] text-muted-foreground">{t("assistant.relatedPassageCue")}</Text>
            <SipButton testID={props.testID() + "-discuss"} label={() => t("assistant.relatedPassageDiscuss")}
              size="xs" variant="secondary" disabled={() => props.discussionBusy() || !pair()}
              onPress={() => {
                const study = pair();
                if (study && !props.discussionBusy()) void props.onDiscuss(question(), study);
              }} />
          </View>
        </If>
      </View>
    </If>
  );
}
