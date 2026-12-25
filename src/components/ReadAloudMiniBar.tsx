/**
 * [INPUT]: depends on nsh primitives (Text, View), readAloud store (articleSpeechActive, readingArticle, inlineTtsHosts, autoNextRewrite, playNextRewriteNow, stopArticleSpeech), appStore.openArticle, sipTts, Icons, SipSpinner, SipTooltip, SIP_ACCENT/SIP_BACKDROP
 * [OUTPUT]: exports ReadAloudMiniBar — a floating bottom-center capsule controlling article / AI answer read-aloud when no inline control is on screen
 * [POS]: Mounted globally in SipShell so article and AI answer read-aloud keep playing in the background across views
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Text, View, windowSize } from "nsh";
import {
  ARTICLE_TTS_OWNER,
  articleSpeechActive,
  autoNextRewrite,
  continuingNext,
  inlineTtsHosts,
  playNextRewriteNow,
  readingArticle,
  setAutoNextRewrite,
  stopArticleSpeech,
} from "../store/readAloud";
import { openArticle } from "../store/appStore";
import { sipTts } from "../utils/ttsController";
import { SIP_ACCENT, SIP_BACKDROP } from "../utils/tokens";
import { Ico, Pause, Play, Shuffle, SkipForward, X } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

const BAR_W = 380;
const owner = () => sipTts.ownerId() ?? "";
// 回答朗读的归属：本地操作栏、学习助理与三类伴读。
const ANSWER_OWNER_RE = /^(ai-answer|assistant|art-chat|book-chat|media-chat):/;
const isAnswer = () => ANSWER_OWNER_RE.test(owner());

const visible = computed(() => {
  const o = owner();
  if (!o || inlineTtsHosts()[o]) return false;
  if (o === ARTICLE_TTS_OWNER) return articleSpeechActive();
  if (!ANSWER_OWNER_RE.test(o)) return false;
  const st = sipTts.state();
  return st === "loading" || st === "playing" || st === "paused" || st === "error";
});

export function ReadAloudMiniBar() {
  const st = () => sipTts.state();
  const loading = () => st() === "loading" || continuingNext();
  const running = () => st() === "playing" || st() === "loading";
  const title = () =>
    isAnswer() ? "AI 回答朗读" : readingArticle()?.title || "文章朗读";
  const btn = "w-7 h-7 rounded-full items-center justify-center hover:bg-accent active:opacity-75";

  function stop() {
    if (owner() === ARTICLE_TTS_OWNER) stopArticleSpeech();
    else sipTts.stop(owner());
  }

  return (
    <If when={visible()}>
      <View
        testID="read-aloud-mini-bar"
        macos={SIP_BACKDROP.popover}
        class="absolute z-40 flex-row items-center gap-1.5 rounded-full border border-border/80 bg-popover/95 shadow-2xl pl-2 pr-1.5 py-1"
        style={{ bottom: 18, width: BAR_W, left: Math.max(12, (windowSize().width - BAR_W) / 2) }}
      >
        <View
          testID="read-aloud-mini-toggle"
          role="button"
          accessibilityLabel={running() ? "暂停朗读" : "继续朗读"}
          style={{ cursor: "pointer" }}
          class="w-8 h-8 rounded-full bg-primary items-center justify-center hover:opacity-90"
          onPress={() => sipTts.toggle()}
        >
          <If when={loading()} else={<Ico icon={running() ? Pause : Play} size={13} class="text-primary-foreground" />}>
            <SipSpinner size={12} color="#FAF5EC" />
          </If>
        </View>

        <View
          role="button"
          style={{ cursor: isAnswer() ? "default" : "pointer" }}
          class="flex-1 min-w-0 px-1"
          onPress={() => {
            const id = readingArticle()?.id;
            if (!isAnswer() && id) void openArticle(id);
          }}
        >
          <SipTooltip label={() => (isAnswer() ? "正在朗读 AI 回答" : "打开正在朗读的文章")} placement="top" />
          <Text class="text-[11.5px] font-medium text-foreground line-clamp-1">{title()}</Text>
          <Text class="text-[10px] text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>
            {continuingNext()
              ? "正在挑下一篇…"
              : `${Math.min(sipTts.index() + 1, sipTts.items().length)} / ${sipTts.items().length}`}
          </Text>
        </View>

        <If when={!isAnswer()}>
          <View
            role="button"
            accessibilityLabel={autoNextRewrite() ? "关闭读完自动续播" : "开启读完自动续播"}
            style={{ cursor: "pointer" }}
            class={autoNextRewrite() ? `${btn} bg-sip-dot/12` : btn}
            onPress={() => setAutoNextRewrite(!autoNextRewrite())}
          >
            <SipTooltip
              label={() => (autoNextRewrite() ? "连播已开：读完随机接下一篇大白话讲解" : "连播已关：读完就停")}
              placement="top"
            />
            <Ico icon={Shuffle} size={12.5} class={autoNextRewrite() ? SIP_ACCENT.icon : "text-muted-foreground"} />
          </View>
          <View
            role="button"
            accessibilityLabel="随机换下一篇"
            style={{ cursor: "pointer" }}
            class={btn}
            onPress={playNextRewriteNow}
          >
            <SipTooltip label="跳过本篇，随机读下一篇大白话讲解" placement="top" />
            <Ico icon={SkipForward} size={13} class="text-muted-foreground" />
          </View>
        </If>

        <View
          testID="read-aloud-mini-stop"
          role="button"
          accessibilityLabel="停止朗读"
          style={{ cursor: "pointer" }}
          class={btn}
          onPress={stop}
        >
          <Ico icon={X} size={13} class="text-muted-foreground" />
        </View>
      </View>
    </If>
  );
}
