/**
 * [INPUT]: 题卡和聊天气泡提供同一处显示的原句、译文与批注。
 * [OUTPUT]: createStudyExcerpt 判断多行或长摘录。StudyExcerptToggle 在原处展开或收起。收起时调用会话定位回调。
 * [POS]: 只改变可见行数。提问、朗读和原文定位始终使用完整材料。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, View } from "nsh";
import { t } from "../utils/i18n";
import { SipButton } from "./SipButton";

// 选读原句最长 170 字。长划线与它的译文共用一次展开，换题从头看。
export function createStudyExcerpt(text: () => string, round?: () => string) {
  const expandedFor = signal<string | null>(null);
  const long = computed(() => {
    const body = text();
    return body.length > 480 || (body.length > 240 && Array.from(body).length > 240)
      || body.split("\n", 7).length > 6;
  });
  const key = () => round?.() ?? text();
  const collapsed = () => long() && expandedFor() !== key();
  const toggle = () => expandedFor.set(collapsed() ? key() : null);
  return { long, collapsed, toggle };
}

export function StudyExcerptToggle(props: {
  excerpt: ReturnType<typeof createStudyExcerpt>;
  testID: string;
  onFold?: () => void;
  onToggle?: () => void;
}) {
  const { long, collapsed, toggle } = props.excerpt;
  return (
    <If when={long()}>
      <View class="flex-row items-center">
        <SipButton testID={props.testID} size="xs" variant="ghost"
          onPress={() => { props.onToggle?.(); toggle(); if (collapsed()) props.onFold?.(); }}
          label={() => t(collapsed() ? "assistant.expandExcerpt" : "assistant.collapseExcerpt")} />
      </View>
    </If>
  );
}
