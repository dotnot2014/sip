/**
 * [INPUT]: readAloud 登记在屏的朗读控制。ttsCatalog 选取当前音色。ttsText 按引擎分句。sipTts 提供当前回答的播放状态。
 * [OUTPUT]: AnswerSpeechButton 原位切换朗读与停止。只在持续等待时显示外圈。在屏时登记为朗读控制，离开后由迷你朗读条接管；合成失败时提示。
 * [POS]: 学习助理与三类伴读共用。换句不改变 AiAnswerActionBar 的布局。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, effect, reduceMotion, signal, View } from "nsh";
import { notify } from "../store/appStore";
import { setInlineTtsHost } from "../store/readAloud";
import { t } from "../utils/i18n";
import { sipButtonTransition } from "../utils/motion";
import { SIP_ACCENT } from "../utils/tokens";
import { resolveActiveTtsProfile } from "../utils/ttsCatalog";
import { sipTts } from "../utils/ttsController";
import { extractArticleSpeechSentences } from "../utils/ttsText";
import { Ico, Volume2 } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SIP_BUTTON_DEFER_SPINNER_MS } from "./SipButton";
import { SipTooltip } from "./SipTooltip";

export function AnswerSpeechButton(props: { ownerId: () => string; content: () => string }) {
  const state = computed(() => sipTts.isOwner(props.ownerId()) ? sipTts.state() : "idle");
  const active = computed(() => state() === "loading" || state() === "playing");
  const label = () => active() ? t("reader.stopReadAloud") : t("assistant.readAnswer");
  const waiting = signal(false);

  // 本地改动：按钮在屏时由它控制；回答离开视图后朗读继续，由全局迷你朗读条接管。
  let hostOwner = "";
  effect(() => {
    const owner = props.ownerId();
    if (owner === hostOwner) return;
    if (hostOwner) setInlineTtsHost(hostOwner, false);
    hostOwner = owner;
    if (owner) setInlineTtsHost(owner, true);
  });
  cleanup(() => {
    if (hostOwner) setInlineTtsHost(hostOwner, false);
  });
  let reportedError = false;
  effect(() => {
    if (state() !== "error") {
      reportedError = false;
      return;
    }
    if (reportedError) return;
    reportedError = true;
    notify(`朗读失败：${sipTts.error() || "语音合成不可用"}`);
  });

  // 命中预取的句子也会经过 loading。只延迟外圈，停止始终可用。
  effect(() => {
    if (state() !== "loading") return;
    const timer = setTimeout(() => waiting.set(true), SIP_BUTTON_DEFER_SPINNER_MS);
    return () => {
      clearTimeout(timer);
      waiting.set(false);
    };
  });

  function toggle() {
    const ownerId = props.ownerId();
    if (!ownerId) return;
    if (active()) {
      sipTts.stop(ownerId);
      return;
    }
    const profile = resolveActiveTtsProfile();
    const sentences = extractArticleSpeechSentences(props.content(), { engine: profile.engine });
    if (!sentences.length) {
      notify(t("assistant.noReadableText"));
      return;
    }
    sipTts.start({ ownerId, profile, items: sentences.map(text => ({ text })), selectionOnly: true });
  }

  return (
    <View
      testID="ai-answer-read-aloud"
      role="button"
      focusable={false}
      onPress={toggle}
      accessibilityLabel={label()}
      accessibilityState={{ busy: waiting() }}
      accessibilityDescription={waiting() ? t("reader.synthesizing") : undefined}
      tooltip={<SipTooltip label={label} />}
      style={{ width: 26, height: 26, flexShrink: 0, cursor: "pointer", ...sipButtonTransition() }}
      class={active()
        ? "relative items-center justify-center rounded-md bg-sip-dot/10 hover:bg-sip-dot/20 active:opacity-75"
        : "relative items-center justify-center rounded-md hover:bg-accent active:opacity-75"}
    >
      <If when={active()} else={<Ico icon={Volume2} size={13.5} class="text-muted-foreground" />}>
        <View class="rounded-[2px] bg-sip-dot" style={{ width: 10, height: 10 }} />
        <If when={waiting()}>
          <View class="absolute" style={{ left: 3, top: 3, pointerEvents: "none" }}>
            <If when={reduceMotion()} else={<SipSpinner size={20} strokeWidth={1.5} color={SIP_ACCENT.mark} />}>
              <View class="rounded-full border border-sip-dot" style={{ width: 20, height: 20 }} />
            </If>
          </View>
        </If>
      </If>
    </View>
  );
}
